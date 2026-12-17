// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";

import {DarkBookVault} from "./DarkBookVault.sol";

/// @title DarkBook
/// @notice A peer-to-peer confidential dark pool on BNB Chain.
///
///         Traders post limit orders whose price and size are encrypted. Funds for an order are
///         locked from the trader's encrypted vault balance when the order is placed. Orders rest
///         on a public list (owner, side, timing are public; price and size are not) until they are
///         cancelled by their owner or swept after expiry, which refunds whatever is still locked.
///
///         Units:
///           - size is in lots; one lot = `lotSize` base-token units
///           - price is quote-token units per lot
///           - a sell order locks size * lotSize base units; a buy order locks size * price quote units
///
///         Invalid or unfunded orders never revert: they are recorded with size zero, look exactly
///         like a funded order from outside, and can never fill.
///
///         Matching: a new order is compared against up to `matchWindow` resting orders on the
///         opposite side, chosen round-robin. Each step compares the two encrypted prices, computes
///         an encrypted fill and settles it at the resting (maker) order's price by moving
///         encrypted balances. Nothing is decrypted and nothing branches on encrypted values, so a
///         step that fills and a step that does not look identical. See docs/SPEC.md section 4.
contract DarkBook is DarkBookVault {
    enum Side {
        Buy,
        Sell
    }

    struct Order {
        address owner;
        Side side;
        bool live;
        uint64 createdAt;
        uint64 expiresAt;
        euint64 price; // quote units per lot
        euint64 remaining; // lots still open
        euint64 locked; // token units still locked (quote for Buy, base for Sell)
    }

    /// @notice Largest accepted size in lots. Larger sizes are treated as size zero.
    uint64 public constant MAX_LOTS = 1e9;
    /// @notice Largest accepted price in quote units per lot. Larger prices are treated as size zero.
    /// @dev MAX_LOTS * MAX_PRICE = 1e18 < 2^64, so size * price can never overflow euint64.
    uint64 public constant MAX_PRICE = 1e9;
    /// @notice Longest allowed order lifetime.
    uint64 public constant MAX_TTL = 7 days;
    /// @notice Upper bound for `matchWindow`. Four steps use about 54% of Zama's default HCU
    ///         per transaction and 63% of the depth limit; three steps use 42% and 55%.
    ///         See docs/SPEC.md section 9.
    uint256 public constant MAX_MATCH_WINDOW = 4;
    /// @notice Most book entries looked at per placement (own and expired orders are skipped).
    uint256 public constant MAX_SCAN = 16;

    /// @notice Base-token units per lot.
    uint64 public immutable lotSize;
    /// @notice Most resting orders a new order is matched against (1..MAX_MATCH_WINDOW).
    ///         Set at deployment so it can follow the HCU limits of the target network.
    uint256 public immutable matchWindow;

    uint256 private _nextOrderId = 1;
    mapping(uint256 id => Order) private _orders;

    /// @dev Live order ids per side, unordered (swap-and-pop on removal).
    mapping(Side side => uint256[]) private _book;
    /// @dev id => index in its side's list, plus one (0 = not listed).
    mapping(uint256 id => uint256) private _bookIndex;
    /// @dev Round-robin position per side: where the next match window starts.
    mapping(Side side => uint256) private _cursor;

    event OrderPlaced(uint256 indexed id, address indexed owner, Side side, uint64 expiresAt);
    event OrderCancelled(uint256 indexed id);
    event OrderExpired(uint256 indexed id);
    event ExcessReleased(uint256 indexed id);
    /// @notice One match step. Emitted whether or not anything filled. The amounts are
    ///         encrypted handles that only the two counterparties (and their auditors) can decrypt.
    event Matched(uint256 indexed takerId, uint256 indexed makerId, euint64 fillLots, euint64 quoteAmount);

    error InvalidLotSize();
    error InvalidMatchWindow(uint256 matchWindow);
    error InvalidTtl(uint64 ttl);
    error OrderNotLive(uint256 id);
    error NotOrderOwner(uint256 id);
    error OrderNotExpired(uint256 id, uint64 expiresAt);
    error NotABuyOrder(uint256 id);

    constructor(
        IERC7984 baseToken_,
        IERC7984 quoteToken_,
        uint64 lotSize_,
        uint256 matchWindow_
    ) DarkBookVault(baseToken_, quoteToken_) {
        // lotSize * MAX_LOTS must fit in uint64.
        require(lotSize_ != 0 && lotSize_ <= type(uint64).max / MAX_LOTS, InvalidLotSize());
        require(matchWindow_ != 0 && matchWindow_ <= MAX_MATCH_WINDOW, InvalidMatchWindow(matchWindow_));
        lotSize = lotSize_;
        matchWindow = matchWindow_;
    }

    // ---------------------------------------------------------------------------------------
    // External: orders
    // ---------------------------------------------------------------------------------------

    /// @notice Place an encrypted limit order.
    /// @param side Buy or Sell (public).
    /// @param encryptedPrice Price in quote units per lot (encrypted).
    /// @param encryptedSize Size in lots (encrypted).
    /// @param inputProof One proof covering both encrypted inputs.
    /// @param ttl Lifetime in seconds, 1..MAX_TTL (public).
    /// @return id The new order id.
    function placeOrder(
        Side side,
        externalEuint64 encryptedPrice,
        externalEuint64 encryptedSize,
        bytes calldata inputProof,
        uint64 ttl
    ) external nonReentrant returns (uint256 id) {
        require(ttl != 0 && ttl <= MAX_TTL, InvalidTtl(ttl));

        euint64 price = FHE.fromExternal(encryptedPrice, inputProof);
        euint64 size = FHE.fromExternal(encryptedSize, inputProof);
        (euint64 remaining, euint64 locked) = _lockFunds(side, price, size);

        id = _nextOrderId++;
        uint64 expiresAt = uint64(block.timestamp) + ttl;
        _storeOrder(id, side, expiresAt, price, remaining, locked);
        emit OrderPlaced(id, msg.sender, side, expiresAt);

        _match(id);
    }

    /// @notice Cancel a live order and return its locked funds to your vault balance.
    function cancelOrder(uint256 id) external nonReentrant {
        Order storage order = _orders[id];
        require(order.live, OrderNotLive(id));
        require(order.owner == msg.sender, NotOrderOwner(id));

        _closeOrder(id, order);
        emit OrderCancelled(id);
    }

    /// @notice Return a buy order's price improvement to your vault balance.
    /// @dev A buy order locks size * its own limit price, but fills settle at the (lower or
    ///      equal) maker price, so the order can hold more than it still needs. This releases
    ///      everything above remaining * price. Kept out of `placeOrder` so matching stays well
    ///      inside Zama's per-transaction HCU depth limit; the frontend calls it after a fill,
    ///      and cancel/sweep return the full locked amount anyway. Safe to call any time.
    function releaseExcess(uint256 id) external nonReentrant {
        Order storage order = _orders[id];
        require(order.live, OrderNotLive(id));
        require(order.owner == msg.sender, NotOrderOwner(id));
        require(order.side == Side.Buy, NotABuyOrder(id));

        euint64 stillNeeded = FHE.mul(order.remaining, order.price);
        _credit(order.owner, address(quoteToken), FHE.sub(order.locked, stillNeeded));
        _setLocked(order, stillNeeded);
        emit ExcessReleased(id);
    }

    /// @notice Close an expired order. Anyone may call this; the funds go back to the owner's
    ///         vault balance.
    function sweep(uint256 id) external nonReentrant {
        Order storage order = _orders[id];
        require(order.live, OrderNotLive(id));
        require(block.timestamp >= order.expiresAt, OrderNotExpired(id, order.expiresAt));

        _closeOrder(id, order);
        emit OrderExpired(id);
    }

    // ---------------------------------------------------------------------------------------
    // External: views
    // ---------------------------------------------------------------------------------------

    /// @notice Public fields of an order plus its encrypted handles.
    ///         Only the owner (and the owner's auditor) can decrypt price, remaining and locked.
    function getOrder(uint256 id) external view returns (Order memory) {
        return _orders[id];
    }

    /// @notice Ids of live orders on one side (unordered).
    function liveOrders(Side side) external view returns (uint256[] memory) {
        return _book[side];
    }

    /// @notice Number of live orders on one side.
    function liveOrderCount(Side side) external view returns (uint256) {
        return _book[side].length;
    }

    /// @notice Where the next match window starts on `side` (index into liveOrders(side),
    ///         modulo its length).
    function cursorOf(Side side) external view returns (uint256) {
        return _cursor[side];
    }

    /// @notice Id that the next order will get.
    function nextOrderId() external view returns (uint256) {
        return _nextOrderId;
    }

    // ---------------------------------------------------------------------------------------
    // Internal
    // ---------------------------------------------------------------------------------------

    /// @dev Locks the funds an order needs from the caller's vault balance.
    ///      Bounds keep size * price and size * lotSize inside uint64. Out-of-bounds or unfunded
    ///      inputs are not rejected (that would reveal them): they lock nothing and the order
    ///      rests with size zero. The same FHE operations run either way.
    function _lockFunds(
        Side side,
        euint64 price,
        euint64 size
    ) private returns (euint64 remaining, euint64 locked) {
        ebool inBounds = FHE.and(FHE.le(size, MAX_LOTS), FHE.le(price, MAX_PRICE));

        address lockToken;
        euint64 need;
        if (side == Side.Sell) {
            lockToken = address(baseToken);
            need = FHE.mul(size, lotSize);
        } else {
            lockToken = address(quoteToken);
            need = FHE.mul(size, price);
        }

        ebool funded;
        (funded, locked) = _tryDebit(msg.sender, lockToken, need, inBounds);
        remaining = FHE.select(funded, size, FHE.asEuint64(0));
    }

    function _storeOrder(
        uint256 id,
        Side side,
        uint64 expiresAt,
        euint64 price,
        euint64 remaining,
        euint64 locked
    ) private {
        Order storage order = _orders[id];
        order.owner = msg.sender;
        order.side = side;
        order.live = true;
        order.createdAt = uint64(block.timestamp);
        order.expiresAt = expiresAt;
        _setPrice(order, price);
        _setRemaining(order, remaining);
        _setLocked(order, locked);
        _listOrder(id, side);
    }

    /// @dev Matches a new order against up to `matchWindow` live resting orders on the opposite
    ///      side, starting at that side's cursor. Which orders are visited depends only on
    ///      public data (book order, owners, expiry), never on encrypted values.
    function _match(uint256 takerId) private {
        Order storage taker = _orders[takerId];
        Side makerSide = taker.side == Side.Buy ? Side.Sell : Side.Buy;
        uint256[] storage list = _book[makerSide];
        uint256 length = list.length;
        if (length == 0) return;

        uint256 start = _cursor[makerSide] % length;
        uint256 scanned;
        uint256 steps;
        while (steps < matchWindow && scanned < length && scanned < MAX_SCAN) {
            uint256 makerId = list[(start + scanned) % length];
            scanned++;
            Order storage maker = _orders[makerId];
            if (maker.owner == taker.owner || block.timestamp >= maker.expiresAt) continue;
            _matchStep(takerId, taker, makerId, maker);
            steps++;
        }
        _cursor[makerSide] = start + scanned;
    }

    /// @dev One match step between a new (taker) order and a resting (maker) order.
    ///      fill = remaining overlap if the prices cross, else 0. Settles at the maker's price.
    ///      Underflow is impossible: fill <= both remainders, and each side's locked amount
    ///      always covers its remainder at the settlement price (maker price <= buyer's limit).
    ///      A buy taker may end up holding more than it needs; see `releaseExcess`.
    function _matchStep(uint256 takerId, Order storage taker, uint256 makerId, Order storage maker) private {
        bool takerBuys = taker.side == Side.Buy;
        ebool crosses = takerBuys ? FHE.ge(taker.price, maker.price) : FHE.le(taker.price, maker.price);
        euint64 fill = FHE.select(crosses, FHE.min(taker.remaining, maker.remaining), FHE.asEuint64(0));
        euint64 quoteAmount = FHE.mul(fill, maker.price);
        euint64 baseAmount = FHE.mul(fill, lotSize);

        _setRemaining(taker, FHE.sub(taker.remaining, fill));
        _setRemaining(maker, FHE.sub(maker.remaining, fill));

        (Order storage buyer, Order storage seller) = takerBuys ? (taker, maker) : (maker, taker);
        _setLocked(buyer, FHE.sub(buyer.locked, quoteAmount));
        _setLocked(seller, FHE.sub(seller.locked, baseAmount));
        _credit(buyer.owner, address(baseToken), baseAmount);
        _credit(seller.owner, address(quoteToken), quoteAmount);

        FHE.allowThis(fill);
        FHE.allowThis(quoteAmount);
        _allowUserAndAuditor(fill, taker.owner);
        _allowUserAndAuditor(fill, maker.owner);
        _allowUserAndAuditor(quoteAmount, taker.owner);
        _allowUserAndAuditor(quoteAmount, maker.owner);
        emit Matched(takerId, makerId, fill, quoteAmount);
    }

    function _closeOrder(uint256 id, Order storage order) private {
        order.live = false;
        _unlistOrder(id, order.side);

        address token = order.side == Side.Sell ? address(baseToken) : address(quoteToken);
        _credit(order.owner, token, order.locked);

        euint64 zero = FHE.asEuint64(0);
        _setRemaining(order, zero);
        _setLocked(order, zero);
    }

    function _listOrder(uint256 id, Side side) private {
        _book[side].push(id);
        _bookIndex[id] = _book[side].length;
    }

    function _unlistOrder(uint256 id, Side side) private {
        uint256[] storage list = _book[side];
        uint256 index = _bookIndex[id] - 1;
        uint256 last = list[list.length - 1];
        list[index] = last;
        _bookIndex[last] = index + 1;
        list.pop();
        delete _bookIndex[id];
    }

    function _setPrice(Order storage order, euint64 value) internal {
        order.price = value;
        _allowOrderValue(order, value);
    }

    function _setRemaining(Order storage order, euint64 value) internal {
        order.remaining = value;
        _allowOrderValue(order, value);
    }

    function _setLocked(Order storage order, euint64 value) internal {
        order.locked = value;
        _allowOrderValue(order, value);
    }

    function _allowOrderValue(Order storage order, euint64 value) private {
        FHE.allowThis(value);
        _allowUserAndAuditor(value, order.owner);
    }
}
