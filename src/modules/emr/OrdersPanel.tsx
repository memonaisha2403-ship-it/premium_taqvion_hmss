import { useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { ClinicalOrder, ClinicalOrderStatus, ClinicalOrderType, OrderPriority } from '../../types/emr';
import { ORDER_TRANSITIONS } from '../../utils/stateMachine';
import { formatINR } from '../../utils/format';
import { Button, Input, Modal, Select, StatusChip, Textarea, type StatusTone } from '../../components/ui';

interface Props {
  encounterId: string;
  orders: ClinicalOrder[];
  onRefresh: () => void;
}

const ORDER_STATUS_TONE: Record<ClinicalOrderStatus, StatusTone> = {
  ordered: 'neutral',
  accepted: 'blue',
  in_progress: 'amber',
  completed: 'green',
  cancelled: 'red',
};

export function OrdersPanel({ encounterId, orders, onRefresh }: Props) {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);

  const [orderType, setOrderType] = useState<ClinicalOrderType>('lab');
  const [serviceId, setServiceId] = useState('');
  const [customName, setCustomName] = useState('');
  const [priority, setPriority] = useState<OrderPriority>('routine');
  const [indication, setIndication] = useState('');
  const [targetSpecialty, setTargetSpecialty] = useState('');

  const [cancelOrder, setCancelOrder] = useState<ClinicalOrder | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  const services = useMemo(() => {
    if (!session) return [];
    const catMap: Record<ClinicalOrderType, string> = {
      lab: 'laboratory',
      imaging: 'radiology',
      procedure: 'procedure',
      referral: 'consultation',
    };
    return api.services.list(session).map((sw) => sw.service).filter((s) => s.category === catMap[orderType]);
  }, [session, orderType]);

  if (!session) return null;

  const handlePlaceOrder = () => {
    const selectedSrv = services.find((s) => s.id === serviceId);
    const name = selectedSrv?.name ?? customName.trim();
    if (!name) {
      pushToast({ variant: 'error', title: 'Select a service or enter order description' });
      return;
    }
    try {
      const ord = api.orders.createOrder(session, {
        encounterId,
        orderType,
        serviceId: selectedSrv?.id,
        serviceName: name,
        priority,
        clinicalIndication: indication,
        targetSpecialty: orderType === 'referral' ? targetSpecialty : undefined,
      });
      setIndication('');
      setCustomName('');
      pushToast({
        variant: 'success',
        title: `Order ${ord.orderNumber} placed`,
        message: '1 idempotent charge event created at patient payer-class tariff.',
      });
      onRefresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Order failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleTransition = (order: ClinicalOrder, nextStatus: ClinicalOrderStatus) => {
    if (nextStatus === 'cancelled') {
      setCancelOrder(order);
      setCancelReason('');
      return;
    }
    try {
      api.orders.transitionOrder(session, order.id, nextStatus);
      pushToast({ variant: 'success', title: `Order ${order.orderNumber} -> ${nextStatus}` });
      onRefresh();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Transition blocked', message: err instanceof Error ? err.message : '' });
    }
  };

  return (
    <div className="space-y-5">
      {can('lab.create') && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <h3 className="text-sm font-bold text-[#020B2D]">
            Place Clinical Order (Single Charge Created Per Order)
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <Select
              label="Order Type"
              value={orderType}
              onChange={(e) => {
                setOrderType(e.target.value as ClinicalOrderType);
                setServiceId('');
              }}
              options={[
                { value: 'lab', label: 'Laboratory Investigation' },
                { value: 'imaging', label: 'Imaging / Radiology' },
                { value: 'procedure', label: 'Clinical Procedure' },
                { value: 'referral', label: 'Specialist Referral' },
              ]}
            />
            <Select
              label="Catalogue Item"
              value={serviceId}
              onChange={(e) => setServiceId(e.target.value)}
              options={[
                { value: '', label: 'Select from service catalogue (or type below)...' },
                ...services.map((s) => ({ value: s.id, label: `${s.code} — ${s.name}` })),
              ]}
            />
            <Select
              label="Priority"
              value={priority}
              onChange={(e) => setPriority(e.target.value as OrderPriority)}
              options={[
                { value: 'routine', label: 'Routine' },
                { value: 'urgent', label: 'Urgent' },
                { value: 'stat', label: 'STAT (Immediate)' },
              ]}
            />
            <Input
              label={orderType === 'referral' ? 'Target Specialty' : 'Custom Name (if unlisted)'}
              value={orderType === 'referral' ? targetSpecialty : customName}
              onChange={(e) =>
                orderType === 'referral' ? setTargetSpecialty(e.target.value) : setCustomName(e.target.value)
              }
              placeholder={orderType === 'referral' ? 'e.g. Cardiology' : 'Optional unlisted item'}
            />
          </div>
          <div className="flex flex-col sm:flex-row gap-3 items-end">
            <div className="flex-1 w-full">
              <Input
                label="Clinical Indication *"
                value={indication}
                onChange={(e) => setIndication(e.target.value)}
                placeholder="e.g. Persistent fever > 3 days; rule out dengue / thrombocytopenia"
              />
            </div>
            <Button variant="primary" leftIcon={<Plus className="h-4 w-4" />} onClick={handlePlaceOrder}>
              Place Order
            </Button>
          </div>
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
        {orders.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">No clinical orders placed for this patient yet.</div>
        ) : (
          orders.map((ord) => {
            const nextSteps = ORDER_TRANSITIONS[ord.status] ?? [];
            return (
              <div key={ord.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-bold text-[#020B2D]">{ord.orderNumber}</span>
                    <span className="text-xs font-bold text-[#020B2D]">{ord.serviceName}</span>
                    <StatusChip
                      tone={ord.priority === 'stat' ? 'red' : ord.priority === 'urgent' ? 'amber' : 'neutral'}
                      label={ord.priority.toUpperCase()}
                    />
                    <StatusChip tone={ORDER_STATUS_TONE[ord.status]} label={ord.status.replace('_', ' ')} />
                  </div>
                  <div className="mt-1 text-xs text-slate-600">
                    Type: <strong className="uppercase">{ord.orderType}</strong> · Indication: {ord.clinicalIndication}
                    {ord.chargeId ? ` · Charge linked (${ord.sourceRef})` : ''}
                    {ord.cancelledReason ? ` · Cancelled: ${ord.cancelledReason}` : ''}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {nextSteps.map((st) => (
                    <Button
                      key={st}
                      variant={st === 'cancelled' ? 'ghost' : 'outline'}
                      size="sm"
                      onClick={() => handleTransition(ord, st)}
                    >
                      {st === 'accepted'
                        ? 'Accept'
                        : st === 'in_progress'
                        ? 'Start'
                        : st === 'completed'
                        ? 'Complete'
                        : 'Cancel'}
                    </Button>
                  ))}
                  <span className="sr-only">{formatINR(0)}</span>
                </div>
              </div>
            );
          })
        )}
      </div>

      <Modal
        open={Boolean(cancelOrder)}
        onClose={() => setCancelOrder(null)}
        title="Cancel Clinical Order"
        footer={
          <>
            <Button variant="outline" onClick={() => setCancelOrder(null)}>Keep Order</Button>
            <Button
              variant="danger"
              onClick={() => {
                if (!cancelOrder) return;
                try {
                  api.orders.transitionOrder(session, cancelOrder.id, 'cancelled', cancelReason);
                  setCancelOrder(null);
                  pushToast({ variant: 'info', title: 'Order cancelled' });
                  onRefresh();
                } catch (err) {
                  pushToast({ variant: 'error', title: 'Validation error', message: err instanceof Error ? err.message : '' });
                }
              }}
            >
              Confirm Cancel
            </Button>
          </>
        }
      >
        <Textarea
          label="Cancellation Reason *"
          rows={3}
          value={cancelReason}
          onChange={(e) => setCancelReason(e.target.value)}
          placeholder="e.g. Ordered in error / patient already completed test outside"
        />
      </Modal>
    </div>
  );
}
