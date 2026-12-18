import { useState } from 'react';
import { Ambulance, Plus } from 'lucide-react';
import { api, getDb } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { AmbulanceTrip } from '../../types/support';
import { Button, Input, Modal, Select, StatusChip } from '../../components/ui';
import { formatDateTimeIST, formatINR } from '../../utils/format';

export function AmbulancePage() {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tick, setTick] = useState(0);
  const [bookModal, setBookModal] = useState(false);
  const [completeTrip, setCompleteTrip] = useState<AmbulanceTrip | null>(null);

  const [vehicleId, setVehicleId] = useState('');
  const [patientId, setPatientId] = useState('');
  const [pickup, setPickup] = useState('');
  const [drop, setDrop] = useState('Arogya Emergency Gate');
  const [tripKind, setTripKind] = useState<AmbulanceTrip['tripKind']>('incoming_er');
  const [endKm, setEndKm] = useState('');

  if (!session) return null;
  const db = getDb();
  const ws = api.ambulance.getWorkspace(session);
  const patients = db.patients.filter((p) => p.tenantId === session.tenantId && p.deletedAt === null);

  const runAction = (fn: () => void, title: string) => {
    try {
      fn();
      pushToast({ variant: 'success', title });
      setTick((n) => n + 1);
    } catch (err) {
      pushToast({ variant: 'error', title: 'Ambulance action blocked', message: err instanceof Error ? err.message : undefined });
    }
  };

  return (
    <div key={tick} className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D] flex items-center gap-2">
            <Ambulance className="h-5 w-5 text-red-600" />
            Ambulance Dispatch &amp; Trip Log
          </h1>
          <p className="text-xs text-slate-600">
            ALS/BLS fleet &amp; EMT crew tracking, dispatch workflow &amp; automatic patient billing charge hooks
          </p>
        </div>
        {can('ambulance.create') && (
          <Button
            variant="primary"
            leftIcon={<Plus className="h-4 w-4" />}
            onClick={() => {
              setVehicleId(ws.vehicles.find((v) => v.status === 'available')?.id ?? '');
              setPatientId(patients[0]?.id ?? '');
              setBookModal(true);
            }}
          >
            Book Ambulance Trip
          </Button>
        )}
      </div>

      {/* Fleet Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {ws.vehicles.map((v) => (
          <div key={v.id} className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-mono font-bold text-sm text-[#020B2D]">{v.vehicleNumber}</span>
              <StatusChip
                tone={v.status === 'available' ? 'green' : v.status === 'dispatched' ? 'amber' : 'red'}
                label={`${v.vehicleType} · ${v.status}`}
              />
            </div>
            <div className="text-xs text-slate-600">Driver: {v.driverName} ({v.driverMobile})</div>
            <div className="text-xs text-slate-600">Crew EMT: {v.emtName}</div>
            <div className="text-[11px] font-mono text-slate-500">Odometer: {v.odometerKm.toLocaleString()} km</div>
          </div>
        ))}
      </div>

      {/* Trips Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-600">
            <tr className="border-b border-slate-200 text-left">
              <th className="p-3">Trip # / Vehicle</th>
              <th className="p-3">Patient</th>
              <th className="p-3">Route</th>
              <th className="p-3">Distance &amp; Fare</th>
              <th className="p-3">Status</th>
              <th className="p-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {ws.trips.map((t) => (
              <tr key={t.id}>
                <td className="p-3">
                  <div className="font-mono font-semibold text-[#020B2D]">{t.tripNumber}</div>
                  <div className="text-[11px] text-slate-500">{t.vehicleNumber} ({t.vehicleType})</div>
                </td>
                <td className="p-3">
                  <div className="font-medium">{t.patientName}</div>
                  <div className="text-[11px] text-slate-500">{t.patientUhid ?? t.contactMobile}</div>
                </td>
                <td className="p-3">
                  <div>{t.pickupLocation} &rarr; {t.dropLocation}</div>
                  <div className="text-[11px] text-slate-500">{formatDateTimeIST(t.bookedAt)}</div>
                </td>
                <td className="p-3 font-mono">
                  <div>{formatINR(t.totalFarePaise)}</div>
                  <div className="text-[11px] text-slate-500">{t.distanceKm > 0 ? `${t.distanceKm} km` : 'Est. base'}</div>
                </td>
                <td className="p-3">
                  <StatusChip
                    tone={t.status === 'completed' ? 'green' : t.status === 'cancelled' ? 'red' : 'amber'}
                    label={t.status}
                  />
                </td>
                <td className="p-3 text-right space-x-1.5">
                  {can('ambulance.update') && t.status === 'booked' && (
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => runAction(() => api.ambulance.transitionTrip(session, t.id, 'dispatched'), 'Ambulance dispatched')}
                    >
                      Dispatch
                    </Button>
                  )}
                  {can('ambulance.update') && (t.status === 'dispatched' || t.status === 'on_scene') && (
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => {
                        setEndKm(String((t.startKm ?? 0) + 15));
                        setCompleteTrip(t);
                      }}
                    >
                      Complete Trip &amp; Bill
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Modal open={bookModal} onClose={() => setBookModal(false)} title="Book Ambulance">
        <div className="space-y-3">
          <Select label="Available Vehicle" value={vehicleId} onChange={(e) => setVehicleId(e.target.value)}>
            {ws.vehicles.filter((v) => v.status === 'available').map((v) => (
              <option key={v.id} value={v.id}>{v.vehicleNumber} ({v.vehicleType}) — {v.driverName}</option>
            ))}
          </Select>
          <Select label="Patient (Account for Charge Hook)" value={patientId} onChange={(e) => setPatientId(e.target.value)}>
            {patients.map((p) => (
              <option key={p.id} value={p.id}>{p.fullName} ({p.uhid})</option>
            ))}
          </Select>
          <Select label="Trip Kind" value={tripKind} onChange={(e) => setTripKind(e.target.value as AmbulanceTrip['tripKind'])}>
            <option value="incoming_er">Incoming ER Pickup</option>
            <option value="interfacility_transfer">Interfacility Transfer</option>
            <option value="discharge_drop">Discharge Drop</option>
          </Select>
          <Input label="Pickup Location" value={pickup} onChange={(e) => setPickup(e.target.value)} />
          <Input label="Drop Location" value={drop} onChange={(e) => setDrop(e.target.value)} />
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setBookModal(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() =>
                runAction(() => {
                  const pat = patients.find((p) => p.id === patientId);
                  api.ambulance.bookTrip(session, {
                    vehicleId,
                    patientId: pat?.id,
                    patientName: pat?.fullName ?? 'Emergency Patient',
                    contactMobile: pat?.mobile ?? '9825000000',
                    pickupLocation: pickup,
                    dropLocation: drop,
                    tripKind,
                  });
                  setBookModal(false);
                }, 'Ambulance trip booked')
              }
            >
              Confirm Booking
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={Boolean(completeTrip)} onClose={() => setCompleteTrip(null)} title={`Complete Trip — ${completeTrip?.tripNumber ?? ''}`}>
        {completeTrip && (
          <div className="space-y-3">
            <div className="text-xs text-slate-600">
              Start Odometer: <strong>{completeTrip.startKm ?? 0} km</strong>
            </div>
            <Input label="Closing Odometer (km)" type="number" value={endKm} onChange={(e) => setEndKm(e.target.value)} />
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setCompleteTrip(null)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={() =>
                  runAction(() => {
                    api.ambulance.transitionTrip(session, completeTrip.id, 'completed', Number(endKm));
                    setCompleteTrip(null);
                  }, 'Trip completed & charged to patient account')
                }
              >
                Complete &amp; Post Charge
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
