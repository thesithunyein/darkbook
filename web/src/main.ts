import {
  ArrowDownRight,
  ArrowUpRight,
  BookOpen,
  ChartNoAxesColumn,
  Coins,
  createIcons,
  ExternalLink,
  Eye,
  ListOrdered,
  LockKeyhole,
  RefreshCw,
  Vault,
  Wallet,
  X,
} from 'lucide';
import {
  BaseError,
  getAddress,
  isAddressEqual,
  parseEventLogs,
  zeroAddress,
  type Address,
  type EIP1193Provider,
  type Hex,
  type TransactionReceipt,
} from 'viem';
import {
  amountInput,
  chain,
  decrypt,
  displayAmount,
  encrypt,
  explorer,
  lotSize,
  makeWallet,
  market,
  marketAbi,
  publicClient,
  readOrder,
  tokenAbi,
  tokens,
  verifyMarket,
  type Token,
} from './chain';
import './style.css';

const element = <T extends HTMLElement = HTMLElement>(id: string) => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing UI element ${id}`);
  return node as T;
};
type Wallet = ReturnType<typeof makeWallet>;
type Provider = EIP1193Provider & { isMetaMask?: boolean };
const walletButton = element<HTMLButtonElement>('wallet');
const walletLabel = element('wallet-label');
const transactionLink = element<HTMLAnchorElement>('transaction');
const book = element<HTMLTableSectionElement>('book');
const hashInput = element<HTMLInputElement>('match-tx');
const copyMatchTx = element<HTMLButtonElement>('copy-match-tx');
const fillsList = element<HTMLUListElement>('fills');
const transferResult = element('transfer-result');
const reviewDialog = element<HTMLDialogElement>('review-dialog');
const reviewSummary = element('review-summary');
const orderForm = element<HTMLFormElement>('order-form');
const vaultAmount = element<HTMLInputElement>('amount');
const maxWithdraw = element<HTMLButtonElement>('max-withdraw');
const depositButton = element<HTMLButtonElement>('deposit');
type BalanceSnapshot = { handle: Hex; amount: bigint };
let balances: Record<Token, BalanceSnapshot> | undefined;
let maxSelected = false;
type OrderDraft = { side: number; price: bigint; size: bigint; ttl: bigint };
let draft: OrderDraft | undefined;
let provider: Provider | undefined;
const subscribedProviders = new WeakSet<Provider>();
let account: Address | undefined;
let chainId = 0;
let session = 0;
let busy = false;
let confirmingTransaction = false;
let revealInProgress = false;
let revealConnectionInterrupted = false;
let marketReady = false;
let selectedOrder: Awaited<ReturnType<typeof readOrder>> | undefined;
let selectedId: bigint | undefined;
let lastTransfer: { token: Token; handle: Hex } | undefined;
let bookRequest = 0;
let bookLoaded = false;
const transactionHashPattern = /^0x[0-9a-f]{64}$/i;
const shortAddress = (address: Address) => `${address.slice(0, 6)}…${address.slice(-4)}`;

const pages = {
  markets: ['Private spot market', 'Encrypted limit orders on BNB Smart Chain.'],
  vault: ['Confidential vault', 'Fund orders and manage your encrypted balances.'],
  orders: ['My orders', 'Manage your orders and privately reveal executions.'],
  docs: ['DarkBook docs', 'Try a trade and see what stays encrypted.'],
} as const;

function showReferenceChart() {
  const frame = element<HTMLIFrameElement>('reference-market-chart');
  if (frame.hasAttribute('src')) return;

  // Host the TradingView chart on its own origin, away from DarkBook's wallet session.
  const url = new URL('https://www.tradingview-widget.com/embed-widget/advanced-chart/?locale=en');
  url.hash = encodeURIComponent(
    JSON.stringify({
      autosize: true,
      symbol: 'BINANCE:BNBUSDT',
      interval: '60',
      timezone: 'Etc/UTC',
      theme: 'dark',
      style: '1',
      allow_symbol_change: false,
      hide_side_toolbar: true,
      hide_volume: false,
      support_host: 'https://www.tradingview.com',
      width: '100%',
      height: '100%',
      utm_source: location.hostname,
      utm_medium: 'widget',
      utm_campaign: 'advanced-chart',
    }),
  );
  frame.src = url.href;
}

function showPage() {
  const hash = location.hash.slice(1);
  const route = Object.hasOwn(pages, hash) ? (hash as keyof typeof pages) : 'markets';
  if (route === 'markets') showReferenceChart();
  const [title, description] = pages[route];
  element('page-title').textContent = title;
  element('page-description').textContent = description;
  document.title = `DarkBook — ${title}`;
  document.querySelectorAll<HTMLElement>('[data-view]').forEach((view) => {
    view.hidden = view.dataset.view !== route;
  });
  document.querySelectorAll<HTMLAnchorElement>('[data-route]').forEach((tab) => {
    if (tab.dataset.route === route) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  });
}

function status(message: string, error = false) {
  const node = element('message');
  node.textContent = message;
  node.parentElement?.classList.toggle('error', error);
}

function renderControls() {
  const connectedAccount = chainId === chain.id ? account : undefined;
  walletLabel.textContent = connectedAccount
    ? shortAddress(connectedAccount)
    : account
      ? 'Switch network'
      : 'Connect wallet';
  walletButton.setAttribute(
    'aria-label',
    connectedAccount ? `Disconnect wallet ${shortAddress(connectedAccount)}` : walletLabel.textContent,
  );
  walletButton.disabled = busy;
  document.querySelectorAll<HTMLButtonElement>('[data-wallet]').forEach((button) => {
    button.disabled = busy || !connectedAccount || !marketReady;
  });
  element<HTMLButtonElement>('cancel-order').disabled ||= !selectedOrder?.live;
  const available = balances?.[tokenSelection()].amount;
  maxWithdraw.disabled ||= !available;
  maxWithdraw.title = available
    ? 'Use the entire available vault balance for withdrawal'
    : 'Reveal a positive vault balance to use Max withdrawal';
  depositButton.disabled ||= maxSelected;
}

function clearMax() {
  if (maxSelected) vaultAmount.value = '';
  maxSelected = false;
}

function hideBalances() {
  balances = undefined;
  clearMax();
  element('base-balance').textContent = 'Hidden';
  element('quote-balance').textContent = 'Hidden';
  element('balance-toggle-label').textContent = 'Reveal balances';
}

function setWallet(nextAccount: Address | undefined, nextChain: number) {
  if (account === nextAccount && chainId === nextChain) return;
  if (account) orderForm.reset();
  closeReview();
  account = nextAccount;
  chainId = nextChain;
  session++;
  hideBalances();
  selectedOrder = undefined;
  selectedId = undefined;
  lastTransfer = undefined;
  transferResult.hidden = true;
  transactionLink.hidden ||= !confirmingTransaction || !!nextAccount;
  element('order-detail').hidden = true;
  fillsList.replaceChildren();
  renderControls();
}

function activeWallet() {
  if (!provider || !account || chainId !== chain.id || !marketReady) {
    throw new Error('Connect a wallet on BNB Smart Chain testnet first.');
  }
  return makeWallet(provider, account);
}

async function assertWallet(wallet: Wallet, expectedSession: number) {
  const [walletChain, [current]] = await Promise.all([wallet.getChainId(), wallet.getAddresses()]);
  if (
    expectedSession !== session ||
    walletChain !== chain.id ||
    !current ||
    !isAddressEqual(current, wallet.account.address)
  ) {
    throw new Error('Wallet or network changed. Start the action again.');
  }
}

async function run(action: (current: number) => Promise<void>) {
  if (busy) return;
  busy = true;
  const current = session;
  renderControls();
  try {
    await action(current);
  } catch (error) {
    if (current === session) {
      const message =
        error instanceof BaseError ? error.shortMessage : error instanceof Error ? error.message : 'Try again.';
      status(message, true);
    }
  } finally {
    busy = false;
    renderControls();
  }
}

async function confirmed(hash: Hex, current: number, label = 'Transaction') {
  const canShowReceipt = () => current === session || !account;
  confirmingTransaction = true;
  if (canShowReceipt()) {
    transactionLink.href = `${explorer}/tx/${hash}`;
    transactionLink.hidden = false;
    status(
      current === session
        ? `${label} submitted. Waiting for BSC testnet confirmation…`
        : `Wallet disconnected. ${label} submitted. Waiting for BSC testnet confirmation…`,
    );
  }
  let receipt: TransactionReceipt;
  try {
    receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 90_000 });
  } catch {
    if (current !== session && !account) {
      status(`Wallet disconnected. ${label} confirmation is pending. Check the transaction link.`, true);
    }
    throw new Error('Confirmation is taking longer than expected. Check the transaction link before retrying.');
  } finally {
    confirmingTransaction = false;
  }
  if (current !== session && !account) {
    status(
      receipt.status === 'success'
        ? `Wallet disconnected. ${label} confirmed on BSC testnet.`
        : `Wallet disconnected. ${label} reverted. Check the transaction link.`,
      receipt.status !== 'success',
    );
  }
  if (receipt.status !== 'success') throw new Error('The transaction reverted. Open the explorer to see its receipt.');
  return receipt;
}

async function reveal(wallet: Wallet, handles: readonly Hex[], current: number, contract?: Address) {
  await assertWallet(wallet, current);
  status('Waiting for your wallet signature and Zama decryption…');
  revealInProgress = true;
  revealConnectionInterrupted = false;
  let verified = false;
  try {
    const result = await decrypt(wallet, handles, contract);
    if (session !== current) return;
    await assertWallet(wallet, current);
    verified = true;
    return result;
  } finally {
    revealInProgress = false;
    if (!verified && revealConnectionInterrupted && session === current) {
      try {
        await assertWallet(wallet, current);
      } catch {
        if (session === current) {
          setWallet(undefined, 0);
          status('Wallet access changed. Reconnect your wallet to reveal private values.');
        }
      }
    }
  }
}

function handleWalletDisconnect() {
  if (revealInProgress) {
    // A wallet prompt can briefly interrupt the provider. Clear existing private
    // values and let the reveal verify the account and chain before displaying new ones.
    revealConnectionInterrupted = true;
    hideBalances();
    fillsList.replaceChildren();
    if (selectedOrder) element('order-summary').textContent = 'Reveal the order to view its private details.';
    return;
  }
  if (!account && !chainId) return;
  setWallet(undefined, 0);
  status(
    confirmingTransaction
      ? 'Wallet disconnected. The submitted transaction is still being tracked.'
      : busy
        ? 'Wallet disconnected during the request. Check your wallet activity for a transaction before retrying.'
        : 'Wallet disconnected.',
  );
}

function connectEvents(injected: Provider) {
  provider = injected;
  if (subscribedProviders.has(injected)) return;
  subscribedProviders.add(injected);
  injected.on('accountsChanged', (addresses) => {
    if (provider !== injected) return;
    const first = addresses[0];
    if (!first) {
      handleWalletDisconnect();
      return;
    }
    const next = getAddress(first);
    if (next === account) return;
    setWallet(next, chainId);
    status('Wallet account changed.');
  });
  injected.on('chainChanged', (hexChain) => {
    const next = Number(hexChain);
    if (provider !== injected || next === chainId) return;
    setWallet(account, next);
    status(chainId === chain.id ? 'Connected to BSC testnet.' : 'Switch to BSC testnet to trade.');
  });
  injected.on('disconnect', () => {
    if (provider !== injected) return;
    handleWalletDisconnect();
  });
}

walletButton.addEventListener(
  'click',
  () =>
    void run(async () => {
      if (account && chainId === chain.id) {
        provider = undefined;
        setWallet(undefined, 0);
        status('Wallet disconnected. Private values cleared.');
        return;
      }
      const injected = provider ?? (window as Window & { ethereum?: Provider }).ethereum;
      if (!injected) throw new Error('Open this site in a browser with MetaMask or another injected EVM wallet.');
      status('Waiting for wallet access…');
      const [address] = await injected.request({ method: 'eth_requestAccounts' });
      if (!address) throw new Error('Choose an account in your wallet.');
      if (Number(await injected.request({ method: 'eth_chainId' })) !== chain.id) {
        const hexChainId = '0x61';
        try {
          await injected.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hexChainId }] });
        } catch (error) {
          if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 4902) throw error;
          await injected.request({
            method: 'wallet_addEthereumChain',
            params: [
              {
                chainId: hexChainId,
                chainName: chain.name,
                nativeCurrency: chain.nativeCurrency,
                rpcUrls: ['https://bsc-testnet-rpc.publicnode.com'],
                blockExplorerUrls: [explorer],
              },
            ],
          });
          await injected.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hexChainId }] });
        }
      }
      connectEvents(injected);
      const [currentAddress] = await injected.request({ method: 'eth_accounts' });
      setWallet(
        currentAddress ? getAddress(currentAddress) : undefined,
        Number(await injected.request({ method: 'eth_chainId' })),
      );
      status(
        account && chainId === chain.id
          ? 'Wallet connected. Claim or deposit test tokens to start.'
          : 'Switch to BSC testnet to trade.',
      );
    }),
);

function form(id: string, action: (data: FormData, current: number, submitter: HTMLElement | null) => Promise<void>) {
  const node = element<HTMLFormElement>(id);
  node.addEventListener('submit', (event) => {
    event.preventDefault();
    const data = new FormData(node);
    void run((current) => action(data, current, event.submitter));
  });
}

function click(id: string, action: (current: number) => Promise<void>) {
  element(id).addEventListener('click', () => void run(action));
}

const tokenSelection = () => element<HTMLSelectElement>('token').value as Token;

function readVaultBalance(owner: Address, token: Token) {
  return publicClient.readContract({
    address: market,
    abi: marketAbi,
    functionName: 'balanceOf',
    args: [owner, tokens[token]],
  });
}

element('token').addEventListener('change', () => {
  clearMax();
  renderControls();
});
vaultAmount.addEventListener('input', () => {
  maxSelected = false;
  renderControls();
});
maxWithdraw.addEventListener('click', () => {
  const token = tokenSelection();
  const balance = balances?.[token].amount;
  if (!balance || maxWithdraw.disabled) return;
  vaultAmount.value = displayAmount(balance);
  maxSelected = true;
  renderControls();
  status(`Filled the amount from your last revealed ${token} balance. Select Withdraw to continue.`);
});

click('faucet', async (current) => {
  const wallet = activeWallet();
  const token = tokenSelection();
  await assertWallet(wallet, current);
  status(`Confirm the public ${token} faucet claim in your wallet.`);
  const hash = await wallet.writeContract({
    address: tokens[token],
    abi: tokenAbi,
    functionName: 'faucet',
    args: [1_000_000_000n],
  });
  await confirmed(hash, current);
  if (session === current) status(`Claim confirmed. You can now deposit ${token} into DarkBook.`);
});

form('vault-form', async (data, current, submitter) => {
  const wallet = activeWallet();
  const token = data.get('token') as Token;
  const tokenAddress = tokens[token];
  const amount = amountInput(String(data.get('amount')));
  const owner = wallet.account.address;
  const deposit = (submitter as HTMLButtonElement | null)?.value !== 'withdraw';
  if (maxSelected) {
    if (deposit) throw new Error('Select Withdraw to use the available vault balance.');
    const snapshot = balances?.[token];
    if (!snapshot || (await readVaultBalance(owner, token)) !== snapshot.handle) {
      if (session !== current) return;
      hideBalances();
      throw new Error('Your available balance changed. Reveal balances again before using Max.');
    }
  }
  transferResult.hidden = true;
  lastTransfer = undefined;
  if (deposit) {
    const isOperator = await publicClient.readContract({
      address: tokenAddress,
      abi: tokenAbi,
      functionName: 'isOperator',
      args: [owner, market],
    });
    if (!isOperator) {
      const { timestamp } = await publicClient.getBlock();
      await assertWallet(wallet, current);
      status(`Approve DarkBook as operator for ${token} for 15 minutes, then confirm the deposit.`);
      const approval = await wallet.writeContract({
        address: tokenAddress,
        abi: tokenAbi,
        functionName: 'setOperator',
        args: [market, Number(timestamp) + 900],
      });
      await confirmed(approval, current, 'Token approval');
    }
  }
  await assertWallet(wallet, current);
  status('Encrypting the amount in your browser…');
  const {
    encryptedValues: [handle],
    inputProof,
  } = await encrypt(owner, [amount]);
  await assertWallet(wallet, current);
  status(`Confirm the encrypted ${deposit ? 'deposit' : 'withdrawal'} in your wallet.`);
  const hash = await wallet.writeContract({
    address: market,
    abi: marketAbi,
    functionName: deposit ? 'deposit' : 'withdraw',
    args: [tokenAddress, handle, inputProof],
  });
  const receipt = await confirmed(hash, current, deposit ? 'Deposit' : 'Withdrawal');
  if (session !== current) return;
  const movement = parseEventLogs({ abi: tokenAbi, eventName: 'ConfidentialTransfer', logs: receipt.logs }).find(
    ({ address, args }) =>
      isAddressEqual(address, tokenAddress) &&
      isAddressEqual(args.from, deposit ? owner : market) &&
      isAddressEqual(args.to, deposit ? market : owner),
  );
  if (movement) lastTransfer = { token, handle: movement.args.amount };
  transferResult.hidden = !movement;
  hideBalances();
  status('Transaction confirmed. Reveal the transferred amount or updated vault balances to check the result.');
});

click('reveal-transfer', async (current) => {
  if (!lastTransfer) return;
  const { token, handle } = lastTransfer;
  const values = await reveal(activeWallet(), [handle], current, tokens[token]);
  if (values) status(`${displayAmount(values[0])} ${token} transferred.`);
});

click('reveal-balances', async (current) => {
  if (balances) {
    hideBalances();
    status('Vault balances hidden.');
    return;
  }
  const wallet = activeWallet();
  const owner = wallet.account.address;
  const [base, quote] = await Promise.all([readVaultBalance(owner, 'cDBK'), readVaultBalance(owner, 'cTUSD')]);
  const values = await reveal(wallet, [base, quote], current);
  if (!values) return;
  balances = { cDBK: { handle: base, amount: values[0] }, cTUSD: { handle: quote, amount: values[1] } };
  element('base-balance').textContent = displayAmount(values[0]);
  element('quote-balance').textContent = displayAmount(values[1]);
  element('balance-toggle-label').textContent = 'Hide balances';
  status('Vault balances revealed in this browser.');
});

function closeReview() {
  draft = undefined;
  reviewSummary.replaceChildren();
  if (reviewDialog.open) reviewDialog.close();
}

function orderAmounts(data: FormData) {
  const price = amountInput(String(data.get('price')));
  const size = amountInput(String(data.get('size')), 0);
  if (price > 1_000_000_000n || size > 1_000_000_000n) {
    throw new Error('Maximum order is 1,000 cTUSD per lot and 1 billion lots.');
  }
  return { price, size };
}

function updateTicketSummary() {
  const data = new FormData(orderForm);
  const buying = data.get('side') === '0';
  const valueOutput = element('ticket-value');
  const reserveOutput = element('ticket-reserve');
  element('ticket-value-label').textContent = buying ? 'Trade size' : 'Value at limit';
  element('ticket-reserve-label').textContent = buying ? 'Maximum reserve' : 'Base reserved';
  try {
    const { price, size } = orderAmounts(data);
    const base = `${displayAmount(size * lotSize)} cDBK`;
    const quote = `${displayAmount(price * size)} cTUSD`;
    valueOutput.textContent = buying ? base : quote;
    reserveOutput.textContent = buying ? quote : base;
  } catch {
    valueOutput.textContent = '—';
    reserveOutput.textContent = '—';
  }
}

orderForm.addEventListener('input', updateTicketSummary);
orderForm.addEventListener('reset', () => queueMicrotask(updateTicketSummary));

form('order-form', async (data) => {
  activeWallet();
  const { price, size } = orderAmounts(data);
  const side = Number(data.get('side'));
  const ttl = BigInt(String(data.get('ttl')));
  draft = { side, price, size, ttl };
  reviewSummary.replaceChildren();
  for (const [label, value] of [
    ['Side', side === 0 ? 'Buy cDBK' : 'Sell cDBK'],
    ['Limit price', `${displayAmount(price)} cTUSD per lot`],
    ['Size', `${size} lots · ${displayAmount(size * lotSize)} cDBK`],
    ['Expires in', element<HTMLSelectElement>('ttl').selectedOptions[0].text],
    side === 0
      ? ['Maximum quote reserved', `${displayAmount(price * size)} cTUSD`]
      : ['Base reserved', `${displayAmount(size * lotSize)} cDBK`],
  ]) {
    const term = document.createElement('dt');
    term.textContent = label;
    const detail = document.createElement('dd');
    detail.textContent = value;
    reviewSummary.append(term, detail);
  }
  reviewDialog.showModal();
});

element('close-review').addEventListener('click', closeReview);
element('edit-order').addEventListener('click', closeReview);
reviewDialog.addEventListener('cancel', (event) => {
  event.preventDefault();
  closeReview();
});

click('confirm-order', async (current) => {
  if (!draft) return;
  const { side, price, size, ttl } = draft;
  closeReview();
  const wallet = activeWallet();
  await assertWallet(wallet, current);
  status('Encrypting price and size in your browser…');
  const {
    encryptedValues: [encryptedPrice, encryptedSize],
    inputProof,
  } = await encrypt(wallet.account.address, [price, size]);
  await assertWallet(wallet, current);
  status('Confirm the encrypted limit order in your wallet.');
  const hash = await wallet.writeContract({
    address: market,
    abi: marketAbi,
    functionName: 'placeOrder',
    args: [side, encryptedPrice, encryptedSize, inputProof, ttl],
  });
  const receipt = await confirmed(hash, current);
  if (session !== current) return;
  const order = parseEventLogs({ abi: marketAbi, eventName: 'OrderPlaced', logs: receipt.logs }).find((log) =>
    isAddressEqual(log.address, market),
  );
  hashInput.value = receipt.transactionHash;
  updateCopyMatchTx();
  orderForm.reset();
  hideBalances();
  if (order) element<HTMLInputElement>('order-id').value = order.args.id.toString();
  location.hash = 'orders';
  status(`Order${order ? ` #${order.args.id}` : ''} recorded. Reveal its execution to check for fills.`);
  void refreshBook();
});

function bookMessage(message: string) {
  book.replaceChildren();
  const cell = book.insertRow().insertCell();
  cell.colSpan = 4;
  cell.textContent = message;
}

async function refreshBook() {
  const request = ++bookRequest;
  const refresh = element<HTMLButtonElement>('refresh');
  const update = element('book-update');
  refresh.disabled = true;
  if (!bookLoaded) bookMessage('Loading market…');
  try {
    if (!marketReady) {
      await verifyMarket();
      marketReady = true;
    }
    const sides = await Promise.all(
      [0, 1].map((side) =>
        publicClient.readContract({
          address: market,
          abi: marketAbi,
          functionName: 'liveOrders',
          args: [side],
        }),
      ),
    );
    const ids = sides
      .flat()
      .sort((a, b) => (a > b ? -1 : 1))
      .slice(0, 12);
    const orders = await Promise.all(ids.map(readOrder));
    if (request !== bookRequest) return;
    bookLoaded = true;
    update.textContent = `Updated ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    if (!orders.length) {
      bookMessage('No listed orders. Place an order to open the market.');
      return;
    }
    book.replaceChildren();
    for (const [index, order] of orders.entries()) {
      const row = book.insertRow();
      const expiry = new Date(Number(order.expiresAt) * 1000);
      row.insertCell().textContent = `#${ids[index]}`;
      const side = row.insertCell();
      side.textContent = order.side === 0 ? 'Buy' : 'Sell';
      side.className = order.side === 0 ? 'order-buy' : 'order-sell';
      row.insertCell().textContent = shortAddress(order.owner);
      const expiryCell = row.insertCell();
      const expired = expiry.getTime() <= Date.now();
      expiryCell.textContent = expired ? 'Expired' : expiry.toLocaleString();
      expiryCell.classList.toggle('order-expired', expired);
    }
  } catch {
    if (request === bookRequest) {
      update.textContent = 'Refresh unavailable';
      if (!bookLoaded) bookMessage('Couldn’t load BSC testnet. Refresh to retry.');
    }
  } finally {
    if (request === bookRequest) {
      refresh.disabled = false;
      renderControls();
    }
  }
}

form('lookup-form', async (data, current) => {
  const wallet = activeWallet();
  const rawId = String(data.get('id')).trim();
  if (!/^\d{1,78}$/.test(rawId) || BigInt(rawId) >= 2n ** 256n || BigInt(rawId) === 0n)
    throw new Error('Enter a valid order ID.');
  element('order-detail').hidden = true;
  const id = BigInt(rawId);
  const order = await readOrder(id);
  if (current !== session) return;
  if (isAddressEqual(order.owner, zeroAddress)) throw new Error('That order ID does not exist.');
  if (!isAddressEqual(order.owner, wallet.account.address)) throw new Error('This order belongs to another wallet.');
  selectedOrder = order;
  selectedId = id;
  element('order-summary').textContent =
    `#${id} · ${order.side === 0 ? 'Buy' : 'Sell'} · ${order.live ? 'Listed' : 'Closed'}`;
  element('order-detail').hidden = false;
  status('Order loaded. Reveal it to check the remaining size.');
});

click('reveal-order', async (current) => {
  if (selectedId === undefined) return;
  const id = selectedId;
  const wallet = activeWallet();
  const order = await readOrder(id);
  const values = await reveal(wallet, [order.price, order.remaining], current);
  if (!values) return;
  element('order-summary').textContent =
    `#${id} · ${values[1]} lots remaining · ${displayAmount(values[0])} cTUSD per lot`;
  status('Order revealed in this browser.');
});

click('cancel-order', async (current) => {
  if (selectedId === undefined) return;
  const wallet = activeWallet();
  await assertWallet(wallet, current);
  status('Confirm the order cancellation in your wallet.');
  const hash = await wallet.writeContract({
    address: market,
    abi: marketAbi,
    functionName: 'cancelOrder',
    args: [selectedId],
  });
  await confirmed(hash, current);
  if (session !== current) return;
  element('order-detail').hidden = true;
  selectedOrder = undefined;
  selectedId = undefined;
  hideBalances();
  status('Order canceled. Any funds it still held have returned to your vault.');
  void refreshBook();
});

function updateCopyMatchTx() {
  copyMatchTx.disabled = !transactionHashPattern.test(hashInput.value.trim());
}

hashInput.addEventListener('input', updateCopyMatchTx);
copyMatchTx.addEventListener('click', async () => {
  const hash = hashInput.value.trim();
  if (!transactionHashPattern.test(hash)) return;
  try {
    await navigator.clipboard.writeText(hash);
    status('Transaction hash copied.');
  } catch {
    hashInput.select();
    status('Copy the selected hash with your browser’s Copy command.');
  }
});

form('fill-form', async (data, current) => {
  const wallet = activeWallet();
  const hash = String(data.get('hash')).trim();
  if (!transactionHashPattern.test(hash)) throw new Error('Enter a full transaction hash beginning with 0x.');
  fillsList.replaceChildren();
  status('Looking up the order transaction on BSC testnet…');
  const receipt = await publicClient.getTransactionReceipt({ hash: hash as Hex });
  const logs = receipt.logs.filter((log) => isAddressEqual(log.address, market));
  if (!parseEventLogs({ abi: marketAbi, eventName: 'OrderPlaced', logs }).length) {
    throw new Error('This transaction did not place a DarkBook order.');
  }
  const steps = parseEventLogs({ abi: marketAbi, eventName: 'Matched', logs });
  const ids = [...new Set(steps.flatMap(({ args }) => [args.takerId, args.makerId]))];
  const addresses = await Promise.all(ids.map(async (id) => [id, (await readOrder(id)).owner] as const));
  const owners = new Map(addresses);
  if (session !== current) return;
  const mine = steps.filter(({ args }) =>
    [args.takerId, args.makerId].some((id) => isAddressEqual(owners.get(id) ?? zeroAddress, wallet.account.address)),
  );
  if (!mine.length) {
    status('This transaction contains no match attempts for the connected wallet.');
    return;
  }
  const values = await reveal(
    wallet,
    mine.flatMap(({ args }) => [args.fillLots, args.quoteAmount]),
    current,
  );
  if (!values) return;
  mine.forEach(({ args }, index) => {
    const size = values[index * 2];
    if (size === 0n) return;
    const quote = values[index * 2 + 1];
    const row = document.createElement('li');
    row.textContent = `Orders #${args.takerId} / #${args.makerId} · ${size} lots (${displayAmount(size * lotSize)} cDBK) at ${displayAmount(quote / size)} cTUSD per lot · ${displayAmount(quote)} cTUSD total`;
    fillsList.append(row);
  });
  status(
    fillsList.children.length
      ? 'Execution revealed in this browser.'
      : 'None of your match attempts in this transaction filled.',
  );
});

element('refresh').addEventListener('click', () => void refreshBook());
window.addEventListener('hashchange', () => {
  closeReview();
  showPage();
  window.scrollTo(0, 0);
});
showPage();
createIcons({
  icons: {
    ArrowDownRight,
    ArrowUpRight,
    BookOpen,
    ChartNoAxesColumn,
    Coins,
    ExternalLink,
    Eye,
    ListOrdered,
    LockKeyhole,
    RefreshCw,
    Vault,
    Wallet,
    X,
  },
  attrs: { 'aria-hidden': 'true', focusable: 'false' },
});
renderControls();
updateTicketSummary();
void refreshBook();
window.setInterval(() => {
  if (
    !document.hidden &&
    (location.hash === '#markets' || !location.hash) &&
    !element<HTMLButtonElement>('refresh').disabled
  ) {
    void refreshBook();
  }
}, 30_000);
