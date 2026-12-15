import type { ApiClient } from '../api/client';
import { get, id, need, rows } from './runtime';

export type BranchItem = { id: string; name: string; unit: string; supplierCount: number };

/** The actor's branch catalogue. item_id is the ID in the mobile items table. */
export async function branchCatalogue(api: ApiClient, search?: string): Promise<BranchItem[]> {
  const path = 'purchase/orders/branch-items';
  const items: BranchItem[] = [];
  let total: number | undefined;
  let lastPage: number | undefined;
  for (let page = 1; lastPage === undefined || page <= lastPage; page += 1) {
    const response = await get(api, path, 'Branch catalogue for the signed-in manager',
      { per_page: 100, page, ...(search ? { search } : {}) });
    const meta = response.meta;
    need(meta?.current_page === page && Number.isInteger(meta.last_page) && meta.last_page >= page &&
      Number.isInteger(meta.total) && meta.total >= 0,
    'The branch catalogue did not provide complete pagination metadata.');
    total ??= meta.total;
    lastPage ??= meta.last_page;
    need(meta.total === total && meta.last_page === lastPage, 'The branch catalogue changed while it was being read.');
    for (const row of rows(response)) {
      need(typeof row.item_name === 'string' && typeof row.item_unit === 'string' && row.item_unit.trim() &&
        Number.isInteger(row.suppliers_count), 'A catalogue entry is missing its mobile item details.');
      items.push({ id: id(row.item_id), name: row.item_name, unit: row.item_unit, supplierCount: row.suppliers_count });
    }
  }
  need(items.length === total && new Set(items.map(item => item.id)).size === total,
    'The branch catalogue is incomplete or has duplicate mobile item IDs.');
  return items;
}

export function linkedMobileItem(items: BranchItem[], product: { name: string; unit: string }) {
  const matches = items.filter(item => item.name === product.name);
  need(matches.length === 1 && matches[0]!.unit.toUpperCase() === product.unit.toUpperCase(),
    'A campaign product lacks a unique matching mobile item and unit in the branch catalogue.');
  const item = matches[0]!;
  need(item.supplierCount > 0, 'A campaign product still has no supplier in the branch catalogue.');
  return item.id;
}
