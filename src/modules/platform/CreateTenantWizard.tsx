import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ArrowLeft, ArrowRight, CheckCircle2 } from 'lucide-react';
import { applyServerSnapshot } from '../../api/cloudSync';
import type { HmsDatabase } from '../../api/store';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { HmsModuleKey, Tenant } from '../../types/tenant';
import { Button, Input, Select } from '../../components/ui';

const wizardSchema = z.object({
  organizationName: z.string().min(3, 'Organisation name is required'),
  legalName: z.string().min(3, 'Legal entity name is required'),
  edition: z.enum(['starter', 'growth', 'enterprise']),
  subscriptionStatus: z.enum(['trial', 'active']),
  hospitalName: z.string().min(3, 'Hospital name is required'),
  hospitalCode: z.string().min(2).max(6),
  registrationNumber: z.string().min(4, 'Registration number is required'),
  gstin: z.string().min(15, 'Valid 15-char GSTIN required').max(15, 'GSTIN must be 15 characters'),
  branchName: z.string().min(3, 'Branch name is required'),
  branchCode: z.string().min(2).max(6),
  city: z.string().min(2, 'City is required'),
  state: z.string().min(2, 'State is required'),
  pinCode: z.string().regex(/^\d{6}$/, 'PIN code must be 6 digits'),
  hospitalPhone: z.string().min(8, 'Phone number is required'),
  hospitalEmail: z.string().email('Valid hospital email required'),
  ownerName: z.string().min(3, 'Owner name is required'),
  ownerEmail: z.string().email('Valid owner email required'),
  ownerUsername: z.string().trim().min(3, 'Username min 3 chars').max(40).regex(/^[a-zA-Z0-9._-]+$/, 'Use letters, numbers, dots, underscores, or hyphens').optional().or(z.literal('')),
  ownerMobile: z.string().regex(/^\d{10}$/, 'Mobile must be exactly 10 digits'),
  ownerPassword: z.string().min(8, 'Initial password must be at least 8 characters'),
});

type WizardForm = z.infer<typeof wizardSchema>;

const STEPS = [
  'Organisation',
  'Hospital & Branch',
  'Owner Account',
  'Modules & Review',
];

const DEFAULT_MODULES: Record<HmsModuleKey, boolean> = {
  opd: true,
  emr: true,
  lab: true,
  pharmacy: true,
  store: true,
  billing: true,
  insurance: true,
  ipd: true,
  er_icu_ot: false,
  support: false,
  portal: true,
  ai_assistant: false,
};

export function CreateTenantWizard() {
  const navigate = useNavigate();
  const session = useAuthStore((s) => s.session)!;
  const pushToast = useToastStore((s) => s.push);
  const [step, setStep] = useState(0);
  const [modules, setModules] = useState<Record<HmsModuleKey, boolean>>(DEFAULT_MODULES);
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const idempotencyKeyRef = useRef(
    `prov-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  );

  const [requirePasswordChange, setRequirePasswordChange] = useState(true);
  const [createdSummary, setCreatedSummary] = useState<{
    hospitalName: string;
    ownerEmail: string;
    ownerUsername?: string;
    requirePasswordChange: boolean;
    founderPasswordPreserved?: boolean;
  } | null>(null);

  const {
    register,
    trigger,
    handleSubmit,
    getValues,
    formState: { errors },
  } = useForm<WizardForm>({
    resolver: zodResolver(wizardSchema),
    defaultValues: {
      edition: 'growth',
      subscriptionStatus: 'active',
      state: 'Gujarat',
      ownerPassword: '',
      ownerUsername: '',
      hospitalEmail: '',
    },
  });

  const stepFields: (keyof WizardForm)[][] = [
    ['organizationName', 'legalName', 'edition', 'subscriptionStatus'],
    ['hospitalName', 'hospitalCode', 'registrationNumber', 'gstin', 'branchName', 'branchCode', 'city', 'state', 'pinCode', 'hospitalPhone', 'hospitalEmail'],
    ['ownerName', 'ownerEmail', 'ownerUsername', 'ownerMobile', 'ownerPassword'],
    [],
  ];

  const handleNext = async () => {
    const valid = await trigger(stepFields[step]);
    if (valid) setStep((s) => Math.min(3, s + 1));
  };

  const onSubmit = async (data: WizardForm) => {
    if (submitting) return;
    setSubmitError('');
    if (!session?.sessionToken) {
      setSubmitError('Your Founder session token is missing or expired. Please sign in again.');
      return;
    }

    setSubmitting(true);
    try {
      const normalizedOwnerEmail = data.ownerEmail.trim().toLowerCase();
      const res = await fetch('/api/v1/platform/tenants/provision', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${session.sessionToken}`,
        },
        body: JSON.stringify({
          idempotencyKey: idempotencyKeyRef.current,
          organizationName: data.organizationName.trim(),
          legalName: data.legalName.trim(),
          edition: data.edition,
          subscriptionStatus: data.subscriptionStatus,
          hospitalName: data.hospitalName.trim(),
          hospitalCode: data.hospitalCode.trim().toUpperCase(),
          registrationNumber: data.registrationNumber.trim(),
          gstin: data.gstin.trim().toUpperCase(),
          branchName: data.branchName.trim(),
          branchCode: data.branchCode.trim().toUpperCase(),
          city: data.city.trim(),
          state: data.state.trim(),
          pinCode: data.pinCode.trim(),
          hospitalPhone: data.hospitalPhone.trim(),
          hospitalEmail: data.hospitalEmail.trim().toLowerCase(),
          ownerName: data.ownerName.trim(),
          ownerEmail: normalizedOwnerEmail,
          ownerUsername: data.ownerUsername?.trim() || undefined,
          ownerMobile: data.ownerMobile.trim(),
          ownerPassword: data.ownerPassword,
          requirePasswordChange,
          modules,
        }),
      });

      const ct = res.headers.get('content-type') || '';
      const payload = (ct.includes('application/json') ? await res.json().catch(() => null) : null) as {
        ok?: boolean;
        message?: string;
        revision?: number;
        updatedAt?: string;
        tenant?: Tenant;
        owner?: {
          email?: string;
          username?: string;
          requirePasswordChange?: boolean;
          founderPasswordPreserved?: boolean;
        };
        db?: HmsDatabase;
      } | null;

      if (!res.ok || !payload?.ok) {
        throw new Error(
          payload?.message || `Failed to provision hospital tenant (HTTP ${res.status}). No partial records were created.`
        );
      }

      if (payload.db) {
        applyServerSnapshot(payload.db, payload.revision, payload.updatedAt);
      }

      const founderPasswordPreserved = Boolean(payload.owner?.founderPasswordPreserved);
      const savedOwnerEmail = payload.owner?.email || normalizedOwnerEmail;
      pushToast({
        variant: 'success',
        title: `Hospital "${data.hospitalName.trim()}" provisioned`,
        message: founderPasswordPreserved
          ? `Linked to founder account (${savedOwnerEmail}). Your existing founder password remains unchanged.`
          : `Owner account ${savedOwnerEmail} and password saved on central server.`,
      });
      setCreatedSummary({
        hospitalName: data.hospitalName.trim(),
        ownerEmail: savedOwnerEmail,
        ownerUsername: payload.owner?.username || data.ownerUsername?.trim() || undefined,
        requirePasswordChange: founderPasswordPreserved ? false : requirePasswordChange,
        founderPasswordPreserved,
      });
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Unable to provision hospital tenant. Please retry.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const values = getValues();

  if (createdSummary) {
    return (
      <div className="mx-auto max-w-xl rounded-xl border border-emerald-200 bg-white p-6 space-y-4">
        <div className="flex items-center gap-2 text-emerald-700">
          <CheckCircle2 className="h-6 w-6" />
          <h1 className="text-lg font-bold text-[#020B2D]">Hospital &amp; Owner Account Created</h1>
        </div>
        <p className="text-xs text-slate-600">
          <strong>{createdSummary.hospitalName}</strong> and its Hospital Owner account are saved in the central server database. The owner can sign in from any laptop, Android, or iPhone browser right away.
        </p>
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs space-y-1.5">
          <div>
            <strong>Login URL:</strong> <span className="font-mono">{window.location.origin}</span>
          </div>
          <div>
            <strong>Owner Email:</strong> <span className="font-mono">{createdSummary.ownerEmail}</span>
          </div>
          {createdSummary.ownerUsername && (
            <div>
              <strong>Owner Username:</strong> <span className="font-mono">{createdSummary.ownerUsername}</span>
            </div>
          )}
          <div>
            <strong>Password Policy:</strong>{' '}
            {createdSummary.founderPasswordPreserved
              ? 'Linked to your existing founder account (your founder password was kept unchanged).'
              : createdSummary.requirePasswordChange
                ? 'Owner must set a permanent password on first sign-in.'
                : 'Initial password active immediately.'}
          </div>
        </div>
        <p className="text-[11px] text-slate-500">
          For security, the initial password is not stored or redisplayed here. Share it directly with the hospital owner via a secure channel.
        </p>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="primary" onClick={() => navigate('/platform/tenants')}>
            Back to Hospital Tenants
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="text-xl font-bold text-[#020B2D]">Onboard Hospital Tenant</h1>
        <p className="text-xs text-slate-600">
          Provisions an isolated tenant, primary hospital, initial branch, default roles, numbering
          series, and owner login.
        </p>
      </div>

      {/* Stepper */}
      <div className="grid grid-cols-4 gap-2">
        {STEPS.map((label, idx) => (
          <div
            key={label}
            className={`rounded-lg border px-3 py-2 text-xs font-semibold ${
              idx === step
                ? 'border-[#020B2D] bg-[#020B2D] text-white'
                : idx < step
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-slate-200 bg-white text-slate-500'
            }`}
          >
            {idx + 1}. {label}
          </div>
        ))}
      </div>

      {submitError && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-medium text-red-800">
          {submitError}
        </div>
      )}

      <form
        onSubmit={handleSubmit(onSubmit)}
        className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
      >
        {step === 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input
              label="Organisation Display Name"
              required
              placeholder="e.g. Sahyadri Care Network"
              error={errors.organizationName?.message}
              {...register('organizationName')}
            />
            <Input
              label="Registered Legal Name"
              required
              placeholder="e.g. Sahyadri Medical Trust"
              error={errors.legalName?.message}
              {...register('legalName')}
            />
            <Select
              label="Subscription Edition"
              options={[
                { value: 'starter', label: 'Starter (Single Branch)' },
                { value: 'growth', label: 'Growth (Multi-Branch)' },
                { value: 'enterprise', label: 'Enterprise (Group Chain)' },
              ]}
              error={errors.edition?.message}
              {...register('edition')}
            />
            <Select
              label="Initial Status"
              options={[
                { value: 'trial', label: 'Trial' },
                { value: 'active', label: 'Active' },
              ]}
              error={errors.subscriptionStatus?.message}
              {...register('subscriptionStatus')}
            />
          </div>
        )}

        {step === 1 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input
              label="Hospital Name"
              required
              placeholder="e.g. Sahyadri Multispecialty Hospital"
              error={errors.hospitalName?.message}
              {...register('hospitalName')}
            />
            <Input
              label="Hospital Short Code"
              required
              placeholder="e.g. SMH"
              error={errors.hospitalCode?.message}
              {...register('hospitalCode')}
            />
            <Input
              label="Clinical Establishment Reg. No."
              required
              placeholder="e.g. GJ/VAD/HOSP/2025/0112"
              error={errors.registrationNumber?.message}
              {...register('registrationNumber')}
            />
            <Input
              label="GSTIN (15 Characters)"
              required
              placeholder="e.g. 24AABCS1234D1Z5"
              error={errors.gstin?.message}
              {...register('gstin')}
            />
            <Input
              label="Main Branch Name"
              required
              placeholder="e.g. Vadodara — Alkapuri"
              error={errors.branchName?.message}
              {...register('branchName')}
            />
            <Input
              label="Branch Code (for UHID/Bills)"
              required
              placeholder="e.g. VDR"
              error={errors.branchCode?.message}
              {...register('branchCode')}
            />
            <Input
              label="City"
              required
              placeholder="Vadodara"
              error={errors.city?.message}
              {...register('city')}
            />
            <Input
              label="State"
              required
              error={errors.state?.message}
              {...register('state')}
            />
            <Input
              label="PIN Code (6 digits)"
              required
              placeholder="390007"
              error={errors.pinCode?.message}
              {...register('pinCode')}
            />
            <Input
              label="Hospital Phone"
              required
              placeholder="02652341100"
              error={errors.hospitalPhone?.message}
              {...register('hospitalPhone')}
            />
            <Input
              label="Hospital Official Email"
              type="email"
              required
              placeholder="info@zydushospital.in"
              error={errors.hospitalEmail?.message}
              {...register('hospitalEmail')}
            />
          </div>
        )}

        {step === 2 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input
              label="Owner Full Name"
              required
              placeholder="Dr. Nirav Parikh"
              error={errors.ownerName?.message}
              {...register('ownerName')}
            />
            <Input
              label="Owner Work Email"
              type="email"
              required
              placeholder="owner@zydushospital.in"
              error={errors.ownerEmail?.message}
              {...register('ownerEmail')}
            />
            <Input
              label="Owner Username (optional)"
              placeholder="zydus.owner"
              hint="Allows signing in with email or username."
              error={errors.ownerUsername?.message}
              {...register('ownerUsername')}
            />
            <Input
              label="Owner Mobile (10 digits)"
              required
              placeholder="9825077889"
              error={errors.ownerMobile?.message}
              {...register('ownerMobile')}
            />
            <div className="sm:col-span-2 space-y-2">
              <Input
                label="Initial Owner Password"
                type="password"
                autoComplete="new-password"
                required
                hint="Minimum 8 characters. Stored strictly hashed on the central server."
                error={errors.ownerPassword?.message}
                {...register('ownerPassword')}
              />
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={requirePasswordChange}
                  onChange={(e) => setRequirePasswordChange(e.target.checked)}
                />
                <span>Require owner to set a new permanent password on first sign-in</span>
              </label>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-4">
            <div>
              <h3 className="text-sm font-bold text-[#020B2D] mb-2">Enable Modules</h3>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {(Object.keys(modules) as HmsModuleKey[]).map((key) => (
                  <label
                    key={key}
                    className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium cursor-pointer hover:bg-slate-50"
                  >
                    <input
                      type="checkbox"
                      checked={modules[key]}
                      onChange={(e) => setModules((m) => ({ ...m, [key]: e.target.checked }))}
                    />
                    <span className="uppercase">{key.replace(/_/g, ' ')}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs space-y-1">
              <div className="font-bold text-[#020B2D]">Provisioning Summary</div>
              <div>
                <strong>Organisation:</strong> {values.organizationName} ({values.edition} ·{' '}
                {values.subscriptionStatus})
              </div>
              <div>
                <strong>Hospital &amp; Branch:</strong> {values.hospitalName} / {values.branchName} (
                {values.branchCode}) — {values.city}, {values.pinCode}
              </div>
              <div>
                <strong>Owner Login:</strong> {values.ownerName} ({values.ownerEmail})
              </div>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between border-t border-slate-200 pt-4">
          <Button
            variant="outline"
            onClick={() => (step === 0 ? navigate('/platform/tenants') : setStep((s) => s - 1))}
            leftIcon={<ArrowLeft className="h-4 w-4" />}
          >
            {step === 0 ? 'Cancel' : 'Back'}
          </Button>

          {step < 3 ? (
            <Button
              variant="primary"
              onClick={handleNext}
              leftIcon={<ArrowRight className="h-4 w-4" />}
            >
              Continue
            </Button>
          ) : (
            <Button
              type="submit"
              variant="primary"
              isLoading={submitting}
              disabled={submitting}
              leftIcon={<CheckCircle2 className="h-4 w-4" />}
            >
              {submitting ? 'Provisioning...' : 'Provision Tenant'}
            </Button>
          )}
        </div>
      </form>
    </div>
  );
}
