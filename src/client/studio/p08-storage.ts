import type { LibraryRights } from '@/shared/library';

export const V3_PREFILL_MATERIALS_KEY = 'dsh-studio.v3-prefill-materials';

export interface PrefillLibraryMaterial {
  id: string;
  version: number;
  title: string;
  rights: LibraryRights;
}

export function writePrefillMaterials(accountId: string, items: PrefillLibraryMaterial[]): boolean {
  try {
    if (items.length > 0) {
      window.sessionStorage.setItem(V3_PREFILL_MATERIALS_KEY + '.' + accountId, JSON.stringify(items));
    } else {
      window.sessionStorage.removeItem(V3_PREFILL_MATERIALS_KEY + '.' + accountId);
    }
    return true;
  } catch {
    return false;
  }
}

export function consumePrefillMaterials(accountId: string): PrefillLibraryMaterial[] {
  try {
    const raw = window.sessionStorage.getItem(V3_PREFILL_MATERIALS_KEY + '.' + accountId);
    if (!raw) return [];
    window.sessionStorage.removeItem(V3_PREFILL_MATERIALS_KEY + '.' + accountId);
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is PrefillLibraryMaterial =>
        Boolean(
          item &&
            typeof item === 'object' &&
            typeof item.id === 'string' &&
            typeof item.version === 'number' &&
            item.version > 0 &&
            typeof item.title === 'string' &&
            item.rights &&
            typeof item.rights === 'object',
        ),
    );
  } catch {
    return [];
  }
}
