import { BrickEconomyError, type SetValues, type Usage, type WriteResult } from './client';
import type { PulledCopy } from './plan';
import type { Api } from './run';

/**
 * A stand-in for BrickEconomy: a collection in memory, a quota that counts every call except
 * usage, and failures that can be queued per operation. The responses are invented.
 */
export type Fault = 'quota' | 'rate' | 'forbidden' | 'lost' | 'dropped' | 'general' | 'conflict';
export class FakeBe {
  items: { itemId: number | null; setNumber: string; condition: string }[] = [];
  nextId = 5000;
  used = 0;
  quota = 100;
  writesEnabled = true;
  knownSets = new Set<string>();
  newValue = 10_000;
  usedValue = 7_500;
  /** What `set/{number}` reports as the used value: BrickEconomy leaves it out for sets still at retail. */
  setUsedValue: number | null = null;
  retail = 9_999;
  calls: string[] = [];
  faults: Partial<Record<string, Fault[]>> = {};

  private tick(op: string) {
    this.calls.push(op);
    if (this.used >= this.quota)
      throw new BrickEconomyError('quota', 429, 'QuotaExceededError', 'daily limit');
    this.used++;
  }
  /** Returns 'lost' when the call should take effect and then fail to answer. */
  private fault(op: string): 'lost' | null {
    const f = this.faults[op]?.shift();
    if (!f) return null;
    if (f === 'lost') return 'lost';
    const err = (kind: ConstructorParameters<typeof BrickEconomyError>[0], status: number | null) =>
      new BrickEconomyError(kind, status, null, `fake ${f}`, kind === 'rate' ? 60 : null);
    if (f === 'quota') throw err('quota', 429);
    if (f === 'rate') throw err('rate', 429);
    if (f === 'forbidden') throw err('forbidden', 403);
    if (f === 'general') throw err('general', 400);
    if (f === 'conflict') throw err('conflict', 409);
    throw err('network', null);
  }

  api(): Api {
    const lost = () => new BrickEconomyError('network', null, null, 'did not answer');
    return {
      getUsage: async (): Promise<Usage> => ({
        quota: this.quota,
        usedToday: this.used,
        remaining: this.quota - this.used,
        resetsAt: new Date('2026-12-13T00:00:00Z'),
        writesEnabled: this.writesEnabled,
      }),
      getSet: async (setNumber): Promise<SetValues> => {
        this.tick('set');
        this.fault('set');
        if (!this.knownSets.has(setNumber))
          throw new BrickEconomyError('unknown_object', 400, 'UnknownObject', 'unknown');
        return {
          setNumber,
          name: 'Invented',
          retired: this.setUsedValue !== null,
          retiredDate: null,
          retailPriceUsCents: this.retail,
          valueNewCents: this.newValue,
          valueUsedCents: this.setUsedValue,
          valueUsedLowCents: null,
          valueUsedHighCents: null,
        };
      },
      pullCollection: async (): Promise<PulledCopy[]> => {
        this.tick('pull');
        this.fault('pull');
        return this.items.map((i) => ({
          itemId: i.itemId,
          setNumber: i.setNumber,
          condition: i.condition,
          valueCents: i.condition === 'new' ? this.newValue : this.usedValue,
          retired: false,
        }));
      },
      addCopies: async ({ setNumber, quantity, condition }): Promise<WriteResult> => {
        this.tick('add');
        const f = this.fault('add');
        if (!this.knownSets.has(setNumber))
          throw new BrickEconomyError('unknown_object', 400, 'UnknownObject', 'unknown');
        const ids: number[] = [];
        for (let i = 0; i < quantity; i++) {
          const itemId = this.nextId++;
          ids.push(itemId);
          this.items.push({ itemId, setNumber, condition });
        }
        if (f === 'lost') throw lost();
        return { setNumber, owned: this.items.length, itemIds: ids };
      },
      updateCondition: async ({ setNumber, itemId, condition }): Promise<WriteResult> => {
        this.tick('update');
        this.fault('update');
        const item = this.items.find((i) => i.itemId === itemId);
        if (!item) throw new BrickEconomyError('unknown_object', 400, 'UnknownObject', 'unknown');
        item.condition = condition;
        return { setNumber, owned: this.items.length, itemIds: [itemId] };
      },
      removeCopy: async ({ setNumber, itemId }): Promise<WriteResult> => {
        this.tick('remove');
        this.fault('remove');
        const at = this.items.findIndex((i) => i.itemId === itemId);
        if (at < 0) throw new BrickEconomyError('unknown_object', 400, 'UnknownObject', 'unknown');
        this.items.splice(at, 1);
        return { setNumber, owned: this.items.length, itemIds: [] };
      },
      removeDetailLess: async ({ setNumber, quantity }): Promise<WriteResult> => {
        this.tick('remove_detail_less');
        this.fault('remove_detail_less');
        let left = quantity;
        this.items = this.items.filter((i) => {
          if (left > 0 && i.itemId === null && i.setNumber === setNumber) {
            left--;
            return false;
          }
          return true;
        });
        return { setNumber, owned: this.items.length, itemIds: [] };
      },
    };
  }
  writes() {
    return this.calls.filter((c) => c === 'add' || c === 'update' || c.startsWith('remove')).length;
  }
}
