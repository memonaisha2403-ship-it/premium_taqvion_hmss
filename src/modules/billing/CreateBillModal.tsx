import { useMemo, useState } from 'react';
import { AlertTriangle, Plus } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import type { BillSeriesType, DiscountReasonCode, DiscountRequest, PackageMaster } from '../../types/billing';
import type { Charge } from '../../types/opd';
import type { Patient } from '../../types/patient';
import { formatINR, rupeesToPaise } from '../../utils/format';
import { Button, Input, Modal, Select } from '../../components/ui';

interface CreateBillModalProps {
  open: boolean;
  onClose: () => void;
  patients: Patient[];
  charges: Charge[];
  packages: PackageMaster[];
  discountRequests: DiscountRequest[];
  initialPatientId?: string;
  onCreated: () => void;
}

export function CreateBillModal({
  open,
  onClose,
  patients,
  charges,
  packages,
  discountRequests,
  initialPatientId,
  onCreated,
}: CreateBillModalProps) {
  const { session, can } = useAuthStore();
  const [patientId, setPatientId] = useState(initialPatientId || patients[0]?.id || '');
  const [seriesType, setSeriesType] = useState<BillSeriesType>('opd');
  const [selectedChargeIds, setSelectedChargeIds] = useState<string[]>([]);
  const [packageId, setPackageId] = useState('');
  const [discountRupees, setDiscountRupees] = useState('0');
  const [discountReasonCode, setDiscountReasonCode] = useState<DiscountReasonCode>('senior_citizen');
  const [discountReasonNote, setDiscountReasonNote] = useState('');
  const [approvedDiscountRequestId, setApprovedDiscountRequestId] = useState('');
  const [markAsTpa, setMarkAsTpa] = useState(false);

  const selectedPatient = useMemo(
    () => patients.find((p) => p.id === patientId),
    [patients, patientId]
  );

  const unbilledForPatient = useMemo(
    () => charges.filter((c) => c.patientId === patientId && c.status === 'unbilled'),
    [charges, patientId]
  );

  const selectedPkg = useMemo(
    () => packages.find((p) => p.id === packageId),
    [packages, packageId]
  );

  const approvedRequestsForPatient = useMemo(
    () =>
      discountRequests.filter(
        (d) => d.patientId === patientId && d.status === 'approved' && !d.appliedToBillId
      ),
    [discountRequests, patientId]
  );

  const previewTotals = useMemo(() => {
    const picked = unbilledForPatient.filter((c) => selectedChargeIds.includes(c.id));
    let gross = picked.reduce((s, c) => s + Math.round(c.unitPricePaise * c.quantity), 0);
    let gst = picked.reduce(
      (s, c) => s + Math.round((Math.round(c.unitPricePaise * c.quantity) * c.gstPercent) / 100),
      0
    );
    if (selectedPkg) {
      gross += selectedPkg.packagePricePaise;
      gst += Math.round((selectedPkg.packagePricePaise * selectedPkg.gstPercent) / 100);
    }
    const discPaise = rupeesToPaise(Number(discountRupees) || 0);
    const pct = gross > 0 ? (discPaise / gross) * 100 : 0;
    return { gross, gst, discPaise, pct, net: Math.max(0, gross - discPaise + gst) };
  }, [unbilledForPatient, selectedChargeIds, selectedPkg, discountRupees]);

  if (!session) return null;

  const toggleCharge = (id: string) => {
    setSelectedChargeIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleSubmitDiscountRequest = () => {
    try {
      api.billing.requestDiscount(session, {
        patientId,
        grossPaise: previewTotals.gross,
        requestedDiscountPaise: previewTotals.discPaise,
        reasonCode: discountReasonCode,
        reasonNote: discountReasonNote || 'Exceeds 10% counter threshold',
      });
      toast.success('Discount approval request submitted for Supervisor review.');
      onCreated();
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const handleCreate = () => {
    try {
      const bill = api.billing.createBill(session, {
        patientId,
        seriesType,
        chargeIds: selectedChargeIds,
        packageId: packageId || undefined,
        discountPaise: previewTotals.discPaise,
        discountReasonCode: previewTotals.discPaise > 0 ? discountReasonCode : undefined,
        discountReasonNote: previewTotals.discPaise > 0 ? discountReasonNote : undefined,
        approvedDiscountRequestId: approvedDiscountRequestId || undefined,
        markAsTpaReceivable: markAsTpa,
      });
      toast.success(`Issued bill ${bill.billNumber}`);
      setSelectedChargeIds([]);
      setPackageId('');
      setDiscountRupees('0');
      onCreated();
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Issue New Bill (Gap-Free Series)"
      subtitle="Select unbilled charge events or a hospital package; GST calculates per line item."
      maxWidthClass="max-w-2xl"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          {previewTotals.pct > 10 && !can('billing.approve') && !approvedDiscountRequestId ? (
            <Button variant="secondary" onClick={handleSubmitDiscountRequest}>
              Submit &gt;10% Discount for Approval
            </Button>
          ) : (
            <Button variant="primary" leftIcon={<Plus className="h-4 w-4" />} onClick={handleCreate}>
              Issue Bill ({formatINR(previewTotals.net)})
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Select
            label="Patient"
            value={patientId}
            onChange={(e) => {
              setPatientId(e.target.value);
              setSelectedChargeIds([]);
            }}
            options={patients.map((p) => ({
              value: p.id,
              label: `${p.fullName} · ${p.uhid} (${p.payerClass.toUpperCase()})`,
            }))}
          />
          <Select
            label="Bill Series (FY 2026-27)"
            value={seriesType}
            onChange={(e) => setSeriesType(e.target.value as BillSeriesType)}
            options={[
              { value: 'opd', label: 'OPD Bill (OPD-...)' },
              { value: 'pharmacy', label: 'Pharmacy Bill (PHB-...)' },
              { value: 'lab', label: 'Lab / Diagnostics Bill (LBB-...)' },
              { value: 'ipd_interim', label: 'IPD Interim Bill (IPB-...)' },
              { value: 'ipd_final', label: 'IPD Final Bill (IPB-...)' },
            ]}
          />
        </div>

        {/* Unbilled Charges */}
        <div className="rounded-lg border border-slate-200 p-3">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-bold text-[#020B2D]">
              Unbilled Charge Events ({unbilledForPatient.length})
            </span>
            {unbilledForPatient.length > 0 && (
              <button
                type="button"
                className="text-xs font-semibold text-[#020B2D] underline cursor-pointer"
                onClick={() => setSelectedChargeIds(unbilledForPatient.map((c) => c.id))}
              >
                Select All
              </button>
            )}
          </div>
          {unbilledForPatient.length === 0 ? (
            <p className="text-xs text-slate-500 py-2">
              No unbilled charges for {selectedPatient?.fullName ?? 'selected patient'}. You can attach a package or post a manual charge first.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 max-h-44 overflow-y-auto">
              {unbilledForPatient.map((c) => (
                <label key={c.id} className="flex items-center justify-between gap-2 py-2 text-xs cursor-pointer">
                  <div className="flex items-center gap-2 min-w-0">
                    <input
                      type="checkbox"
                      checked={selectedChargeIds.includes(c.id)}
                      onChange={() => toggleCharge(c.id)}
                    />
                    <div className="truncate">
                      <span className="font-semibold text-[#020B2D]">{c.serviceName}</span>
                      <span className="ml-2 font-mono text-[10px] text-slate-500">
                        {c.sourceRef} · Qty {c.quantity} · GST {c.gstPercent}%
                      </span>
                    </div>
                  </div>
                  <span className="font-mono font-semibold tabular-nums shrink-0">
                    {formatINR(c.totalPaise)}
                  </span>
                </label>
              ))}
            </div>
          )}
        </div>

        {/* Optional Package */}
        <Select
          label="Optional Hospital / Scheme Package"
          value={packageId}
          onChange={(e) => setPackageId(e.target.value)}
          options={[
            { value: '', label: 'None — Itemised billing' },
            ...packages.map((p) => ({
              value: p.id,
              label: `${p.code} · ${p.name} (${formatINR(p.packagePricePaise)})${
                p.isUnverifiedPlaceholder ? ' [UNVERIFIED]' : ''
              }`,
            })),
          ]}
        />
        {selectedPkg?.isUnverifiedPlaceholder && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
            <span>{selectedPkg.disclaimerNote}</span>
          </div>
        )}

        {/* Discount */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Input
            label="Discount (₹)"
            type="number"
            min="0"
            value={discountRupees}
            onChange={(e) => setDiscountRupees(e.target.value)}
          />
          <Select
            label="Discount Reason Code"
            value={discountReasonCode}
            onChange={(e) => setDiscountReasonCode(e.target.value as DiscountReasonCode)}
            options={[
              { value: 'senior_citizen', label: 'Senior Citizen' },
              { value: 'staff_welfare', label: 'Staff Welfare' },
              { value: 'financial_hardship', label: 'Financial Hardship' },
              { value: 'management_courtesy', label: 'Management Courtesy' },
              { value: 'package_adjustment', label: 'Package Adjustment' },
            ]}
          />
          <Input
            label="Discount Remarks"
            placeholder="Optional note / approval ref"
            value={discountReasonNote}
            onChange={(e) => setDiscountReasonNote(e.target.value)}
          />
        </div>

        {approvedRequestsForPatient.length > 0 && (
          <Select
            label="Use Pre-Approved Discount Request"
            value={approvedDiscountRequestId}
            onChange={(e) => {
              const id = e.target.value;
              setApprovedDiscountRequestId(id);
              const found = approvedRequestsForPatient.find((r) => r.id === id);
              if (found) {
                setDiscountRupees(String(found.requestedDiscountPaise / 100));
                setDiscountReasonCode(found.reasonCode);
                setDiscountReasonNote(found.reasonNote);
              }
            }}
            options={[
              { value: '', label: 'None' },
              ...approvedRequestsForPatient.map((r) => ({
                value: r.id,
                label: `${r.discountPercent}% (${formatINR(r.requestedDiscountPaise)}) · Approved by ${r.approvedByName}`,
              })),
            ]}
          />
        )}

        {previewTotals.pct > 10 && !can('billing.approve') && !approvedDiscountRequestId && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900">
            Discount is <strong>{previewTotals.pct.toFixed(1)}%</strong> (&gt;10% counter threshold). Submit for Supervisor approval or attach an approved request.
          </div>
        )}

        <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
          <input
            type="checkbox"
            checked={markAsTpa}
            onChange={(e) => setMarkAsTpa(e.target.checked)}
          />
          Flag net balance as TPA / Insurer Receivable
        </label>

        <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 flex items-center justify-between text-xs">
          <span>
            Gross {formatINR(previewTotals.gross)} · Discount {formatINR(previewTotals.discPaise)} · GST{' '}
            {formatINR(previewTotals.gst)}
          </span>
          <span className="text-sm font-bold text-[#020B2D] tabular-nums">
            Net Payable: {formatINR(previewTotals.net)}
          </span>
        </div>
      </div>
    </Modal>
  );
}
