import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Plus, RefreshCw, Search, ShieldAlert, Utensils } from 'lucide-react';
import { api, getDb } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { Patient } from '../../types/patient';
import type { DietOrder, TherapeuticDietType } from '../../types/support';
import type { IpdAdmission } from '../../types/ipd';
import { Button, EmptyState, Input, Modal, Select, StatusChip, Textarea } from '../../components/ui';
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

function describePatientAllergies(patient: Patient | undefined): {
  tone: 'red' | 'amber' | 'green';
  label: string;
} {
  if (!patient) {
    return { tone: 'amber', label: 'Allergy info unavailable' };
  }
  const list = Array.isArray(patient.allergies) ? patient.allergies : [];
  if (list.length > 0) {
    return { tone: 'red', label: `Allergies: ${list.join(', ')}` };
  }
  if (patient.allergyStatus === 'unverified') {
    return { tone: 'amber', label: 'Allergy info unavailable / unverified' };
  }
  return { tone: 'green', label: 'No known allergies recorded' };
}

export function DietaryPage() {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState(false);

  const [patientSearch, setPatientSearch] = useState('');
  const [patientId, setPatientId] = useState('');
  const [admissionId, setAdmissionId] = useState('');
  const [wardBed, setWardBed] = useState('AHM-GW-01');
  const [dietType, setDietType] = useState<TherapeuticDietType>('Soft');
  const [mealSlot, setMealSlot] = useState<DietOrder['mealSlot']>('Lunch');
  const [mealItemsText, setMealItemsText] = useState('Steamed Rice, Moong Dal, Curd');
  const [specialInstructions, setSpecialInstructions] = useState('');
  const [billableMeal, setBillableMeal] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const scopeKey = `${session?.tenantId ?? ''}:${session?.branchId ?? ''}`;

  // Reset transient modal/form state whenever tenant or branch changes
  useEffect(() => {
    setOpen(false);
    setPatientSearch('');
    setPatientId('');
    setAdmissionId('');
    setSpecialInstructions('');
    setBillableMeal(false);
  }, [scopeKey]);

  const workspaceState = useMemo(() => {
    if (!session) {
      return {
        orders: [] as DietOrder[],
        activeAdmissions: [] as IpdAdmission[],
        patients: [] as Patient[],
        error: null as string | null,
      };
    }
    try {
      const db = getDb();
      const ws = api.dietary.getWorkspace(session);
      const orders = Array.isArray(ws?.orders) ? ws.orders : [];
      const activeAdmissions = Array.isArray(ws?.activeAdmissions) ? ws.activeAdmissions : [];
      const patients = Array.isArray(db?.patients)
        ? db.patients.filter(
            (p) =>
              p &&
              p.tenantId === session.tenantId &&
              p.deletedAt === null &&
              !p.mergedIntoPatientId
          )
        : [];
      return { orders, activeAdmissions, patients, error: null };
    } catch (err) {
      return {
        orders: [] as DietOrder[],
        activeAdmissions: [] as IpdAdmission[],
        patients: [] as Patient[],
        error: err instanceof Error ? err.message : 'Unable to load Dietary & Kitchen workspace.',
      };
    }
  }, [session, tick]);

  const filteredPatients = useMemo(() => {
    const q = patientSearch.trim().toLowerCase();
    if (!q) return workspaceState.patients;
    return workspaceState.patients.filter(
      (p) =>
        (p.fullName || '').toLowerCase().includes(q) ||
        (p.uhid || '').toLowerCase().includes(q)
    );
  }, [workspaceState.patients, patientSearch]);

  if (!session) return null;

  if (!can('dietary.view')) {
    return (
      <div className="mx-auto my-8 max-w-xl rounded-xl border border-amber-200 bg-white p-6 shadow-xs">
        <div className="flex items-start gap-3">
          <ShieldAlert className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <h1 className="text-sm font-bold text-[#020B2D]">Permission Required</h1>
            <p className="mt-1 text-xs text-slate-600">
              Your current role does not have access to Dietary &amp; Kitchen (`dietary.view`).
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (workspaceState.error) {
    return (
      <div className="mx-auto my-8 max-w-xl rounded-xl border border-red-200 bg-white p-6 shadow-xs" role="alert">
        <div className="flex items-start gap-3">
          <AlertTriangle className="h-5 w-5 text-red-600 shrink-0 mt-0.5" />
          <div className="space-y-2">
            <h1 className="text-sm font-bold text-[#020B2D]">Unable to Load Dietary &amp; Kitchen</h1>
            <p className="text-xs text-slate-600">{workspaceState.error}</p>
            <Button
              size="sm"
              variant="primary"
              leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
              onClick={() => setTick((n) => n + 1)}
            >
              Retry
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const { orders, activeAdmissions, patients } = workspaceState;
  const selectedPatient = patients.find((p) => p.id === patientId);
  const selectedAllergyMeta = describePatientAllergies(selectedPatient);
  const patientAdmissions = activeAdmissions.filter((a) => !patientId || a.patientId === patientId);
  const isNpoSelected = dietType === 'NPO';

  const runAction = (fn: () => void, title: string) => {
    try {
      fn();
      pushToast({ variant: 'success', title });
      setTick((n) => n + 1);
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Dietary / Kitchen Ticket Blocked',
        message: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const openNewOrderModal = () => {
    const firstPatient = patients[0];
    setPatientSearch('');
    setPatientId(firstPatient?.id ?? '');
    const matchAdm = activeAdmissions.find((a) => a.patientId === firstPatient?.id);
    setAdmissionId(matchAdm?.id ?? '');
    setWardBed(matchAdm?.bedCode ?? 'AHM-GW-01');
    setDietType('Soft');
    setMealSlot('Lunch');
    setMealItemsText('Steamed Rice, Moong Dal, Curd');
    setSpecialInstructions('');
    setBillableMeal(false);
    setOpen(true);
  };

  const handleSaveOrder = () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      runAction(() => {
        api.dietary.createDietOrder(session, {
          patientId,
          admissionId: admissionId || undefined,
          wardBed,
          dietType,
          mealSlot,
          mealItems: isNpoSelected
            ? ['NPO — Nil Per Oral']
            : mealItemsText.split(',').map((s) => s.trim()).filter(Boolean),
          specialInstructions: specialInstructions.trim() || undefined,
          billableMeal: isNpoSelected ? false : billableMeal,
          mealChargePaise: 25000,
        });
        setOpen(false);
      }, 'Diet order created');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div key={scopeKey} className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D] flex items-center gap-2">
            <Utensils className="h-5 w-5 text-emerald-600" />
            Dietary &amp; Therapeutic Kitchen
          </h1>
          <p className="text-xs text-slate-600">
            Therapeutic diet orders, kitchen tickets &amp; ward tray delivery — automatic NPO &amp; recorded food-allergy blocking
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={() => setTick((n) => n + 1)}
          >
            Refresh
          </Button>
          {can('dietary.create') && (
            <Button
              variant="primary"
              leftIcon={<Plus className="h-4 w-4" />}
              disabled={patients.length === 0}
              onClick={openNewOrderModal}
            >
              New Diet Order
            </Button>
          )}
        </div>
      </div>

      {patients.length === 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
          No registered patients found for this hospital yet. Register a patient in the Patients module before creating a diet order.
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
        {orders.length === 0 ? (
          <div className="p-6">
            <EmptyState
              title="No dietary orders yet"
              description="Create a therapeutic diet order to begin kitchen operations."
              action={
                can('dietary.create') && patients.length > 0 ? (
                  <Button variant="primary" size="sm" leftIcon={<Plus className="h-3.5 w-3.5" />} onClick={openNewOrderModal}>
                    New Diet Order
                  </Button>
                ) : undefined
              }
            />
          </div>
        ) : (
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
              {orders.map((o) => {
                const items = Array.isArray(o.mealItems) ? o.mealItems : [];
                return (
                  <tr key={o.id} className={o.isNpo ? 'bg-red-50/40' : ''}>
                    <td className="p-3 font-mono font-semibold text-[#020B2D]">
                      <div>{o.orderNumber}</div>
                      {o.kitchenTicketNumber && (
                        <div className="text-[11px] text-emerald-700">{o.kitchenTicketNumber}</div>
                      )}
                    </td>
                    <td className="p-3">
                      <div className="font-medium text-[#020B2D]">
                        {o.patientName} ({o.patientUhid})
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {o.wardBed} · {o.mealSlot}
                      </div>
                    </td>
                    <td className="p-3">
                      <StatusChip tone={o.isNpo ? 'red' : 'blue'} label={o.dietType} />
                      {o.billableMeal && (
                        <div className="text-[11px] text-slate-600 mt-0.5">
                          Billed: {formatINR(o.mealChargePaise || 0)}
                        </div>
                      )}
                    </td>
                    <td className="p-3 text-slate-700">
                      <div>{items.length > 0 ? items.join(', ') : '—'}</div>
                      {o.specialInstructions && (
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          Note: {o.specialInstructions}
                        </div>
                      )}
                    </td>
                    <td className="p-3">
                      <StatusChip
                        tone={
                          o.status === 'delivered'
                            ? 'green'
                            : o.status === 'cancelled'
                            ? 'red'
                            : 'amber'
                        }
                        label={o.status.replace(/_/g, ' ')}
                      />
                    </td>
                    <td className="p-3 text-right">
                      <div className="inline-flex flex-wrap justify-end gap-1.5">
                        {can('dietary.update') && o.status === 'ordered' && (
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() =>
                              runAction(
                                () => api.dietary.generateKitchenTicket(session, o.id),
                                'Kitchen ticket generated'
                              )
                            }
                          >
                            Generate KOT
                          </Button>
                        )}
                        {can('dietary.update') && o.status === 'ticket_generated' && (
                          <>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                runAction(
                                  () => api.dietary.advanceStatus(session, o.id, 'preparing'),
                                  'Meal preparation started'
                                )
                              }
                            >
                              Prepare Meal
                            </Button>
                            <Button
                              size="sm"
                              variant="primary"
                              onClick={() =>
                                runAction(
                                  () => api.dietary.advanceStatus(session, o.id, 'dispatched'),
                                  'Tray dispatched'
                                )
                              }
                            >
                              Dispatch Tray
                            </Button>
                          </>
                        )}
                        {can('dietary.update') && o.status === 'preparing' && (
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() =>
                              runAction(
                                () => api.dietary.advanceStatus(session, o.id, 'dispatched'),
                                'Tray dispatched'
                              )
                            }
                          >
                            Dispatch Tray
                          </Button>
                        )}
                        {can('dietary.update') &&
                          (o.status === 'dispatched' || o.status === 'preparing') && (
                            <Button
                              size="sm"
                              variant="primary"
                              onClick={() =>
                                runAction(
                                  () => api.dietary.advanceStatus(session, o.id, 'delivered'),
                                  'Meal delivered'
                                )
                              }
                            >
                              Mark Delivered
                            </Button>
                          )}
                        {can('dietary.update') &&
                          (o.status === 'ordered' ||
                            o.status === 'ticket_generated' ||
                            o.status === 'preparing') && (
                            <Button
                              size="sm"
                              variant="danger"
                              onClick={() =>
                                runAction(
                                  () => api.dietary.advanceStatus(session, o.id, 'cancelled'),
                                  'Diet order cancelled'
                                )
                              }
                            >
                              Cancel
                            </Button>
                          )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <Modal open={open} onClose={() => setOpen(false)} title="New Therapeutic Diet Order">
        <div className="space-y-3">
          <div className="relative">
            <Input
              label="Search Patient (Name or UHID)"
              value={patientSearch}
              onChange={(e) => setPatientSearch(e.target.value)}
              placeholder="Type patient name or UHID..."
            />
            <Search className="pointer-events-none absolute right-3 top-8 h-3.5 w-3.5 text-slate-400" />
          </div>

          <Select
            label="Patient"
            value={patientId}
            onChange={(e) => {
              const nextId = e.target.value;
              setPatientId(nextId);
              const matchAdm = activeAdmissions.find((a) => a.patientId === nextId);
              setAdmissionId(matchAdm?.id ?? '');
              if (matchAdm?.bedCode) setWardBed(matchAdm.bedCode);
            }}
          >
            {filteredPatients.length === 0 ? (
              <option value="">No matching patients</option>
            ) : (
              filteredPatients.map((p) => {
                const aList = Array.isArray(p.allergies) ? p.allergies : [];
                const suffix =
                  aList.length > 0
                    ? ` — Allergies: ${aList.join(', ')}`
                    : p.allergyStatus === 'unverified'
                    ? ' — Allergy info unverified'
                    : '';
                return (
                  <option key={p.id} value={p.id}>
                    {p.fullName} ({p.uhid}){suffix}
                  </option>
                );
              })
            )}
          </Select>

          {selectedPatient && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
              <span className="font-semibold text-slate-600">Allergy Check:</span>
              <StatusChip tone={selectedAllergyMeta.tone} label={selectedAllergyMeta.label} />
              <span className="text-[11px] text-slate-500">
                Verify full dietary restrictions clinically before tray dispatch.
              </span>
            </div>
          )}

          {activeAdmissions.length === 0 ? (
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
              No active IPD admissions in this branch. You can still enter the ward/bed location manually.
            </div>
          ) : (
            <Select
              label="Active IPD Admission (optional)"
              value={admissionId}
              onChange={(e) => {
                const nextAdmId = e.target.value;
                setAdmissionId(nextAdmId);
                const adm = activeAdmissions.find((a) => a.id === nextAdmId);
                if (adm) {
                  setPatientId(adm.patientId);
                  setWardBed(adm.bedCode || wardBed);
                }
              }}
            >
              <option value="">— No linked admission / manual ward —</option>
              {patientAdmissions.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.ipdNumber} · {a.patientName} ({a.bedCode || a.wardName})
                </option>
              ))}
            </Select>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Input
              label="Ward / Bed"
              value={wardBed}
              onChange={(e) => setWardBed(e.target.value)}
            />
            <Select
              label="Diet Type"
              value={dietType}
              onChange={(e) => setDietType(e.target.value as TherapeuticDietType)}
            >
              {DIET_TYPES.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </Select>
            <Select
              label="Meal Slot"
              value={mealSlot}
              onChange={(e) => setMealSlot(e.target.value as DietOrder['mealSlot'])}
            >
              <option value="Breakfast">Breakfast</option>
              <option value="Lunch">Lunch</option>
              <option value="Evening Snack">Evening Snack</option>
              <option value="Dinner">Dinner</option>
            </Select>
          </div>

          <Input
            label="Meal Items (comma-separated)"
            value={isNpoSelected ? 'NPO — Nil Per Oral' : mealItemsText}
            disabled={isNpoSelected}
            onChange={(e) => setMealItemsText(e.target.value)}
          />

          <Textarea
            label="Special Instructions (optional)"
            rows={2}
            value={specialInstructions}
            onChange={(e) => setSpecialInstructions(e.target.value)}
            placeholder="e.g., No added salt, warm soup, diabetic portion..."
          />

          {!isNpoSelected && (
            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={billableMeal}
                onChange={(e) => setBillableMeal(e.target.checked)}
              />
              <span>Post special therapeutic / attendant meal charge (₹250) on KOT</span>
            </label>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={!patientId || submitting}
              onClick={handleSaveOrder}
            >
              {submitting ? 'Saving...' : 'Save Order'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
