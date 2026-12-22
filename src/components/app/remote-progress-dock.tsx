import { ensureRemoteProgressListeners, useRemoteOps } from '@/lib/remote-ops';
import { useEffect, useState } from 'react';

type RemoteOpCard = typeof import('./remote-op-card').RemoteOpCard;

export function RemoteProgressDock() {
  const ops = useRemoteOps((s) => s.ops);
  const active = ops.length > 0;
  const [Card, setCard] = useState<RemoteOpCard | null>(null);

  useEffect(() => {
    ensureRemoteProgressListeners();
  }, []);

  useEffect(() => {
    if (!active || Card) return;
    void import('./remote-op-card')
      .then((m) => setCard(() => m.RemoteOpCard))
      .catch((error) => console.error('[l8git] Remote progress failed to load', error));
  }, [active, Card]);

  if (!active || !Card) return null;

  return (
    <div className='pointer-events-none fixed bottom-4 right-4 z-[65] flex flex-col gap-2'>
      {ops.map((op) => (
        <Card key={op.opId} op={op} />
      ))}
    </div>
  );
}
