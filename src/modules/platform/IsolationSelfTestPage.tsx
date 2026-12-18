import { useState } from 'react';
import { Play, ShieldCheck } from 'lucide-react';
import { api } from '../../api';
import type { IsolationCheckResult } from '../../api/tenants';
import { useAuthStore } from '../../store/useAuthStore';
import { Button, StatusChip } from '../../components/ui';

export function IsolationSelfTestPage() {
  const session = useAuthStore((s) => s.session)!;
  const [results, setResults] = useState<IsolationCheckResult[] | null>(null);

  const runTest = () => {
    const res = api.tenants.runIsolationSelfTest(session);
    setResults(res);
  };

  const passedCount = results?.filter((r) => r.passed).length ?? 0;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">Tenant Isolation Self-Test</h1>
          <p className="text-xs text-slate-600">
            Executes simulated cross-tenant read attempts and verifies Super Admin zero patient-data
            access in the API layer.
          </p>
        </div>
        <Button
          variant="primary"
          leftIcon={<Play className="h-4 w-4" />}
          onClick={runTest}
        >
          Run Isolation Self-Test
        </Button>
      </div>

      {!results ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
          <ShieldCheck className="mx-auto h-10 w-10 text-[#020B2D] mb-3" />
          <h2 className="text-sm font-bold text-[#020B2D]">Ready to Verify Multi-Tenant Boundaries</h2>
          <p className="mt-1 text-xs text-slate-600 max-w-md mx-auto">
            Click &ldquo;Run Isolation Self-Test&rdquo; to attempt cross-tenant reads between seeded
            hospitals and confirm every unauthorized probe is blocked and logged.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 flex items-center justify-between">
            <div className="text-sm font-bold text-[#020B2D]">
              Self-Test Summary: {passedCount} / {results.length} Assertions Passed
            </div>
            <StatusChip
              tone={passedCount === results.length ? 'green' : 'red'}
              label={passedCount === results.length ? 'ALL CHECKS PASSED' : 'FAILURE DETECTED'}
            />
          </div>

          <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
            {results.map((r) => (
              <div key={r.id} className="p-4 flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="text-sm font-bold text-[#020B2D]">{r.title}</div>
                  <div className="mt-1 text-xs text-slate-600">
                    Actor: <strong>{r.actorDescription}</strong> → Target:{' '}
                    <strong>{r.targetDescription}</strong>
                  </div>
                  <div className="mt-1 font-mono text-xs text-slate-700">{r.detail}</div>
                </div>
                <StatusChip tone={r.passed ? 'green' : 'red'} label={r.passed ? 'PASS' : 'FAIL'} />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
