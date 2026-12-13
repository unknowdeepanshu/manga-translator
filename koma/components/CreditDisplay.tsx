import { useCallback, useEffect, useState } from 'react';
import { creditService } from '~/services/credit-service';
import { authStore } from '~/stores/auth-store';

export function CreditDisplay({ refreshKey = 0 }: { refreshKey?: number }) {
  const { user } = authStore.useAuthState();
  const [balance, setBalance] = useState<number | null>(null);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    if (!user) { setBalance(null); return; }
    try {
      setBalance(await creditService.getBalance());
      setError(false);
    } catch {
      setBalance(null);
      setError(true);
    }
  }, [user]);

  useEffect(() => { void load(); }, [load, refreshKey]);

  if (!user) return <span className="text-[11px] text-koma-muted">Not signed in</span>;
  if (error) return <span className="text-[11px] text-koma-danger">Balance unavailable</span>;
  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-koma-ink" title="Credit balance">
      <img
        src={chrome.runtime.getURL('/icons/coin.png')}
        width={12}
        height={12}
        alt=""
        aria-hidden="true"
        draggable={false}
        className="select-none"
      />
      {balance == null ? '…' : balance}
    </span>
  );
}
