import { task } from 'hardhat/config';
import { definePlugin } from 'hardhat/plugins';
import type { HardhatPlugin } from 'hardhat/types/plugins';

const darkbookTasks: HardhatPlugin = definePlugin({
  id: 'darkbook-tasks',
  tasks: [
    task('accounts', 'Prints the accounts exposed by the selected network')
      .setAction(() => import('./actions/accounts.js'))
      .build(),
    task('darkbook:limits', "Reads Zama's HCU limits on this network and recommends a match window")
      .setAction(() => import('./actions/limits.js'))
      .build(),
  ],
});

export default darkbookTasks;
