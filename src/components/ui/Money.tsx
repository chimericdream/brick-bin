import { formatMoney } from '@/lib/money';

import ui from './ui.module.css';

/** Money with two decimals; a real zero is printed, in the muted tone. */
export function Money({ cents }: { cents: number | null }) {
  if (cents === null) return <span className={ui.muted}>—</span>;
  return <span className={cents === 0 ? ui.muted : undefined}>{formatMoney(cents)}</span>;
}
