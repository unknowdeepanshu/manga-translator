import { useCallback } from 'react';
import { imageStore } from '~/stores/image-store';

export function useImageSelection() {
  const candidates = imageStore.useCandidates();

  const toggle = useCallback((id: string) => {
    const c = imageStore.get(id);
    if (c) imageStore.patch(id, { selected: !c.selected });
  }, []);

  const setSelected = useCallback((id: string, selected: boolean) => {
    imageStore.patch(id, { selected });
  }, []);

  const selectAll = useCallback(() => {
    imageStore.list().forEach((c) => imageStore.patch(c.id, { selected: true }));
  }, []);

  const selectNone = useCallback(() => {
    imageStore.list().forEach((c) => imageStore.patch(c.id, { selected: false }));
  }, []);

  return {
    candidates,
    selectedCount: candidates.filter((c) => c.selected).length,
    toggle, setSelected, selectAll, selectNone,
  };
}
