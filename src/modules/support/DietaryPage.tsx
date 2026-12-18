import { useState } from 'react';
import { Plus, Utensils } from 'lucide-react';
import { api, getDb } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { DietOrder, TherapeuticDietType } from '../../types/support';
import { Button, Input, Modal, Select, StatusChip } from '../../components/ui';
import { formatINR } from '../../utils/format';

const DIET_TYPES: TherapeuticDietType[] = [
  'Normal',
  'Diabetic',
  'Renal Low-K',
  'Cardiac Low-Salt',
  'Soft',
  'Liquid',
  'High-Protein',
  'NPO',
];

export function DietaryPage() {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState(false);

  const [patientId, setPatientId] = useState('');
  const [wardBed, setWardBed] = useState('AHM-GW-01');
  const [dietType, setDietType] = useState<TherapeuticDietType>('Soft');
  const [mealSlot, setMealSlot] = useState<DietOrder['mealSlot']>('Lunch');
  const [mealItemsText, setMealItemsText] = useState('Steamed Rice, Moong Dal, Curd');
  const [billableMeal, setBillableMeal] = useState(false);

  if (!session) return null;
  const db = getDb();
  const ws = api.dietary.getWorkspace(session);
  const patients = db.patients.filter((p) => p.tenantId === session.tenantId && p.deletedAt === null);

  const runAction = (fn: () => void, title: string) => {
    try {
      fn();
      pushToast({ variant: 'success', title });
      setTick((n) => n + 1);
    } catch (err) {
      pushToast({ variant: 'error', title: 'Dietary / Kitchen Ticket Blocked', message: err instanceof Error ? err.message : undefined });
    }
  };

  return (
    <div key={tick} className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D] flex items-center gap-2">
            <Utensils className="h-5 w-5 text-emerald-600" />
            Dietary &amp; Therapeutic Kitchen
          </h1>
          <p className="text-xs text-slate-600">
            Therapeutic diet orders, kitchen tickets &amp; ward tray delivery — automatic NPO &amp; food-allergy blocking
          </p>
        </div>
        {can('dietary.create') && (
          <Button
            variant="primary"
            leftIcon={<Plus className="h-4 w-4" />}
            onClick={() => {
              setPatientId(patients[0]?.id ?? '');
              setOpen(true);
            }}
          >
            New Diet Order
          </Button>
        )}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-600">
            <tr className="border-b border-slate-200 text-left">
              <th className="p-3">Order # / KOT</th>
              <th className="p-3">Patient &amp; Bed</th>
              <th className="p-3">Therapeutic Diet</th>
              <th className="p-3">Meal Items</th>
              <th className="p-3">Status</th>
              <th className="p-3 text-right">Kitchen Flow</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {ws.orders.map((o) => (
              <tr key={o.id} className={o.isNpo ? 'bg-red-50/40' : ''}>
                <td className="p-3 font-mono font-semibold text-[#020B2D]">
                  <div>{o.orderNumber}</div>
                  {o.kitchenTicketNumber && <div className="text-[11px] text-emerald-700">{o.kitchenTicketNumber}</div>}
                </td>
                <td className="p-3">
                  <div className="font-medium text-[#020B2D]">{o.patientName} ({o.patientUhid})</div>
                  <div className="text-[11px] text-slate-500">{o.wardBed} · {o.mealSlot}</div>
                </td>
                <td className="p-3">
                  <StatusChip tone={o.isNpo ? 'red' : 'blue'} label={o.dietType} />
                  {o.billableMeal && <div className="text-[11px] text-slate-600 mt-0.5">Billed: {formatINR(o.mealChargePaise)}</div>}
                </td>
                <td className="p-3 text-slate-700">{o.mealItems.join(', ')}</td>
                <td className="p-3">
                  <StatusChip
                    tone={o.status === 'delivered' ? 'green' : o.status === 'cancelled' ? 'red' : 'amber'}
                    label={o.status}
                  />
                </td>
                <td className="p-3 text-right space-x-1.5">
                  {can('dietary.update') && o.status === 'ordered' && (
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => runAction(() => api.dietary.generateKitchenTicket(session, o.id), 'Kitchen ticket generated')}
                    >
                      Generate KOT
                    </Button>
                  )}
                  {can('dietary.update') && o.status === 'ticket_generated' && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => runAction(() => api.dietary.advanceStatus(session, o.id, 'dispatched'), 'Tray dispatched')}
                    >
                      Dispatch Tray
                    </Button>
                  )}
                  {can('dietary.update') && (o.status === 'dispatched' || o.status === 'preparing') && (
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => runAction(() => api.dietary.advanceStatus(session, o.id, 'delivered'), 'Meal delivered')}
                    >
                      Mark Delivered
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Modal open={open} onClose={() => setOpen(false)} title="New Therapeutic Diet Order">
        <div className="space-y-3">
          <Select label="Patient" value={patientId} onChange={(e) => setPatientId(e.target.value)}>
            {patients.map((p) => (
              <option key={p.id} value={p.id}>
                {p.fullName} ({p.uhid}){p.allergies.length > 0 ? ` — Allergies: ${p.allergies.join(', ')}` : ''}
              </option>
            ))}
          </Select>
          <div className="grid grid-cols-3 gap-3">
            <Input label="Ward / Bed" value={wardBed} onChange={(e) => setWardBed(e.target.value)} />
            <Select label="Diet Type" value={dietType} onChange={(e) => setDietType(e.target.value as TherapeuticDietType)}>
              {DIET_TYPES.map((d) => <option key={d} value={d}>{d}</option>)}
            </Select>
            <Select label="Meal Slot" value={mealSlot} onChange={(e) => setMealSlot(e.target.value as DietOrder['mealSlot'])}>
              <option value="Breakfast">Breakfast</option>
              <option value="Lunch">Lunch</option>
              <option value="Evening Snack">Evening Snack</option>
              <option value="Dinner">Dinner</option>
            </Select>
          </div>
          <Input label="Meal Items (comma-separated)" value={mealItemsText} onChange={(e) => setMealItemsText(e.target.value)} />
          <label className="flex items-center gap-2 text-xs text-slate-700">
            <input type="checkbox" checked={billableMeal} onChange={(e) => setBillableMeal(e.target.checked)} />
            <span>Post special therapeutic / attendant meal charge (₹250) on KOT</span>
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() =>
                runAction(() => {
                  api.dietary.createDietOrder(session, {
                    patientId,
                    wardBed,
                    dietType,
                    mealSlot,
                    mealItems: mealItemsText.split(',').map((s) => s.trim()).filter(Boolean),
                    billableMeal,
                    mealChargePaise: 25000,
                  });
                  setOpen(false);
                }, 'Diet order created')
              }
            >
              Save Order
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
