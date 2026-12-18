import { useMemo, useState } from 'react';
import { History, Plus, ReceiptText } from 'lucide-react';
import { api } from '../../api';
import type { ServiceWithPrices } from '../../api/services';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { PriceListType, ServiceCategory } from '../../types/catalog';
import { formatINR, formatISTDateTime, rupeesToPaise } from '../../utils/format';
import {
  Button,
  DataTable,
  Drawer,
  Input,
  Modal,
  Select,
  StatusChip,
  Textarea,
  type DataColumn,
} from '../../components/ui';

export function ServicesPricingPage() {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tick, setTick] = useState(0);
  const [categoryFilter, setCategoryFilter] = useState<string>('all');

  // Create service modal
  const [createModal, setCreateModal] = useState(false);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [category, setCategory] = useState<ServiceCategory>('laboratory');
  const [deptName, setDeptName] = useState('General Medicine');
  const [sacHsn, setSacHsn] = useState('999319');
  const [gstPercent, setGstPercent] = useState('0');
  const [cashRs, setCashRs] = useState('500');

  // Update price modal
  const [priceModalRow, setPriceModalRow] = useState<ServiceWithPrices | null>(null);
  const [editPriceList, setEditPriceList] = useState<PriceListType>('cash');
  const [newAmountRs, setNewAmountRs] = useState('');
  const [priceReason, setPriceReason] = useState('');

  // History drawer
  const [historyRow, setHistoryRow] = useState<ServiceWithPrices | null>(null);

  const services = useMemo(() => {
    void tick;
    if (!session) return [];
    const list = api.services.list(session);
    return categoryFilter === 'all'
      ? list
      : list.filter((item) => item.service.category === categoryFilter);
  }, [session, tick, categoryFilter]);

  const historicalInvoices = useMemo(() => {
    void tick;
    if (!session) return [];
    return api.services.getHistoricalInvoices(session);
  }, [session, tick]);

  const priceHistory = useMemo(() => {
    void tick;
    if (!session || !historyRow) return [];
    return api.services.getPriceHistory(session, historyRow.service.id);
  }, [session, historyRow, tick]);

  if (!session) return null;

  const handleCreateService = () => {
    try {
      const hospitals = api.admin.getHospitals(session);
      api.services.createService(session, {
        hospitalId: hospitals[0]?.id ?? session.hospitalId,
        code,
        name,
        category,
        departmentName: deptName,
        sacHsnCode: sacHsn,
        gstPercent: Number(gstPercent) || 0,
        cashPricePaise: rupeesToPaise(Number(cashRs) || 0),
      });
      setCreateModal(false);
      setCode('');
      setName('');
      setTick((x) => x + 1);
      pushToast({ variant: 'success', title: 'Service added with 5 price lists' });
    } catch (err) {
      pushToast({ variant: 'error', title: 'Error', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleUpdatePrice = () => {
    if (!priceModalRow) return;
    try {
      api.services.updatePrice(
        session,
        priceModalRow.service.id,
        editPriceList,
        rupeesToPaise(Number(newAmountRs) || 0),
        priceReason
      );
      setPriceModalRow(null);
      setTick((x) => x + 1);
      pushToast({
        variant: 'success',
        title: 'New Price Version Published',
        message: 'Historical invoices remain pinned to their original price version.',
      });
    } catch (err) {
      pushToast({ variant: 'error', title: 'Error', message: err instanceof Error ? err.message : '' });
    }
  };

  const columns: DataColumn<ServiceWithPrices>[] = [
    {
      key: 'code',
      header: 'Code',
      sortValue: (r) => r.service.code,
      csvValue: (r) => r.service.code,
      render: (r) => <span className="font-mono text-xs font-semibold">{r.service.code}</span>,
    },
    {
      key: 'name',
      header: 'Service & Department',
      sortValue: (r) => r.service.name,
      csvValue: (r) => r.service.name,
      render: (r) => (
        <div>
          <div className="font-semibold text-[#020B2D]">{r.service.name}</div>
          <div className="text-[11px] text-slate-500">
            {r.service.category.replace('_', '/')} · {r.service.departmentName} · SAC {r.service.sacHsnCode}
          </div>
        </div>
      ),
    },
    {
      key: 'cash',
      header: 'Cash',
      align: 'right',
      sortValue: (r) => r.currentPrices.cash?.amountPaise ?? 0,
      csvValue: (r) => (r.currentPrices.cash?.amountPaise ?? 0) / 100,
      render: (r) => formatINR(r.currentPrices.cash?.amountPaise ?? 0),
    },
    {
      key: 'tpa',
      header: 'TPA',
      align: 'right',
      csvValue: (r) => (r.currentPrices.tpa?.amountPaise ?? 0) / 100,
      render: (r) => formatINR(r.currentPrices.tpa?.amountPaise ?? 0),
    },
    {
      key: 'corp',
      header: 'Corporate',
      align: 'right',
      csvValue: (r) => (r.currentPrices.corporate?.amountPaise ?? 0) / 100,
      render: (r) => formatINR(r.currentPrices.corporate?.amountPaise ?? 0),
    },
    {
      key: 'pmjay',
      header: 'PM-JAY',
      align: 'right',
      csvValue: (r) => (r.currentPrices.pmjay?.amountPaise ?? 0) / 100,
      render: (r) => formatINR(r.currentPrices.pmjay?.amountPaise ?? 0),
    },
    {
      key: 'actions',
      header: 'Tariff Actions',
      align: 'right',
      render: (r) => (
        <div className="inline-flex items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            leftIcon={<History className="h-3.5 w-3.5" />}
            onClick={() => setHistoryRow(r)}
          >
            History
          </Button>
          {can('services.update') && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setPriceModalRow(r);
                setEditPriceList('cash');
                setNewAmountRs(String((r.currentPrices.cash?.amountPaise ?? 0) / 100));
                setPriceReason('');
              }}
            >
              Revise Price
            </Button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">Service Catalogue &amp; Versioned Tariffs</h1>
          <p className="text-xs text-slate-600">
            All tariffs use integer paise internally and versioned snapshots so price revisions never
            alter past invoices.
          </p>
        </div>

        {can('services.create') && (
          <Button variant="primary" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setCreateModal(true)}>
            Add Service
          </Button>
        )}
      </div>

      {/* Historical Invoice Snapshot Proof */}
      {historicalInvoices.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <ReceiptText className="h-5 w-5 text-[#020B2D] mt-0.5 shrink-0" />
            <div className="text-xs">
              <div className="font-bold text-[#020B2D]">
                Pinned Historical Invoice Snapshot: {historicalInvoices[0].invoice.invoiceNumber}
              </div>
              <div className="text-slate-600 mt-0.5">
                Patient: {historicalInvoices[0].invoice.patientName} ({historicalInvoices[0].invoice.uhid}) ·
                Lines:{' '}
                {historicalInvoices[0].lines
                  .map((l) => `${l.serviceName} @ ${formatINR(l.unitPricePaise)} [${l.priceVersionId}]`)
                  .join(' | ')}
              </div>
            </div>
          </div>
          <StatusChip tone="green" label={`Total Locked: ${formatINR(historicalInvoices[0].invoice.totalPaise)}`} />
        </div>
      )}

      <DataTable
        rows={services}
        columns={columns}
        keyField={(r) => r.service.id}
        searchText={(r) => `${r.service.code} ${r.service.name} ${r.service.departmentName}`}
        searchPlaceholder="Search service code, name, department..."
        exportFilename="taqvion-service-catalogue.csv"
        onExportLogged={(count) => api.audit.recordExport(session, 'services', count)}
        toolbarExtra={
          <select
            aria-label="Filter by category"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-[#020B2D]"
          >
            <option value="all">All Categories</option>
            <option value="consultation">Consultation</option>
            <option value="laboratory">Laboratory</option>
            <option value="radiology">Radiology</option>
            <option value="procedure">Procedure</option>
            <option value="room_bed">Room / Bed</option>
            <option value="package">Package</option>
          </select>
        }
      />

      {/* Add Service Modal */}
      <Modal
        open={createModal}
        onClose={() => setCreateModal(false)}
        title="Add New Billable Service"
        footer={
          <>
            <Button variant="outline" onClick={() => setCreateModal(false)}>Cancel</Button>
            <Button variant="primary" onClick={handleCreateService}>Save Service</Button>
          </>
        }
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input label="Service Code" required value={code} onChange={(e) => setCode(e.target.value)} placeholder="LAB-IRON-01" />
          <Select
            label="Category"
            value={category}
            onChange={(e) => setCategory(e.target.value as ServiceCategory)}
            options={[
              { value: 'consultation', label: 'Consultation' },
              { value: 'laboratory', label: 'Laboratory' },
              { value: 'radiology', label: 'Radiology' },
              { value: 'procedure', label: 'Procedure' },
              { value: 'room_bed', label: 'Room / Bed' },
              { value: 'package', label: 'Package' },
            ]}
          />
          <Input label="Service Name" required value={name} onChange={(e) => setName(e.target.value)} placeholder="Serum Iron & TIBC Profile" className="sm:col-span-2" />
          <Input label="Department" required value={deptName} onChange={(e) => setDeptName(e.target.value)} />
          <Input label="SAC / HSN Code" required value={sacHsn} onChange={(e) => setSacHsn(e.target.value)} />
          <Input label="Cash Tariff (₹)" type="number" required value={cashRs} onChange={(e) => setCashRs(e.target.value)} />
          <Input label="GST %" type="number" required value={gstPercent} onChange={(e) => setGstPercent(e.target.value)} />
        </div>
      </Modal>

      {/* Revise Price Modal */}
      <Modal
        open={Boolean(priceModalRow)}
        onClose={() => setPriceModalRow(null)}
        title="Publish New Price Version"
        subtitle={priceModalRow ? `${priceModalRow.service.code} — ${priceModalRow.service.name}` : undefined}
        footer={
          <>
            <Button variant="outline" onClick={() => setPriceModalRow(null)}>Cancel</Button>
            <Button variant="primary" onClick={handleUpdatePrice}>Publish Version</Button>
          </>
        }
      >
        {priceModalRow && (
          <div className="space-y-4">
            <Select
              label="Price List"
              value={editPriceList}
              onChange={(e) => {
                const pl = e.target.value as PriceListType;
                setEditPriceList(pl);
                setNewAmountRs(String((priceModalRow.currentPrices[pl]?.amountPaise ?? 0) / 100));
              }}
              options={[
                { value: 'cash', label: 'Cash' },
                { value: 'corporate', label: 'Corporate' },
                { value: 'tpa', label: 'TPA / Insurance' },
                { value: 'pmjay', label: 'PM-JAY' },
                { value: 'staff', label: 'Staff Welfare' },
              ]}
            />
            <Input
              label="New Tariff Amount (₹)"
              type="number"
              required
              value={newAmountRs}
              onChange={(e) => setNewAmountRs(e.target.value)}
            />
            <Textarea
              label="Revision Reason (Audit Required)"
              required
              rows={2}
              value={priceReason}
              onChange={(e) => setPriceReason(e.target.value)}
              placeholder="e.g. Annual FY 2026-27 tariff revision approved by Trustee"
            />
          </div>
        )}
      </Modal>

      {/* Price History Drawer */}
      <Drawer
        open={Boolean(historyRow)}
        onClose={() => setHistoryRow(null)}
        title="Tariff Version History"
        subtitle={historyRow ? `${historyRow.service.code} — ${historyRow.service.name}` : undefined}
      >
        <div className="space-y-3">
          {priceHistory.map((pv) => (
            <div key={pv.id} className="rounded-lg border border-slate-200 p-3 text-xs space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-bold uppercase text-[#020B2D]">
                  {pv.priceList} · v{pv.version}
                </span>
                <StatusChip tone={pv.isCurrent ? 'green' : 'neutral'} label={pv.isCurrent ? 'Current' : 'Superseded'} />
              </div>
              <div className="text-sm font-bold tabular-nums text-[#020B2D]">
                {formatINR(pv.amountPaise)}
              </div>
              <div className="text-slate-600">{pv.changeReason}</div>
              <div className="font-mono text-[11px] text-slate-400">
                ID: {pv.id} · Effective: {formatISTDateTime(pv.effectiveFrom)}
              </div>
            </div>
          ))}
        </div>
      </Drawer>
    </div>
  );
}
