import { Suspense, lazy, type ComponentType, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { useAuthStore } from './store/useAuthStore';
import type { PermissionCode } from './types/auth';
import { getDemoPanelById, isRouteAllowedForDemoPanels } from './data/demoPanels';
import { AppShell } from './components/layout/AppShell';
import { LoadingState } from './components/ui';
import { LoginPage } from './modules/auth/LoginPage';
import { DemoLoginPage } from './modules/auth/DemoLoginPage';
import { NoAccessPage } from './modules/auth/NoAccessPage';
import { ForcePasswordChangePage } from './modules/auth/ForcePasswordChangePage';

function lazyNamed<T extends Record<string, ComponentType<any>>, K extends keyof T>(
  loader: () => Promise<T>,
  key: K
) {
  return lazy(async () => {
    try {
      const mod = await loader();
      return { default: mod[key] as ComponentType<Record<string, never>> };
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      const isFetchFailure =
        msg.includes('Failed to fetch dynamically imported module') ||
        msg.includes('Importing a module script failed') ||
        msg.includes('error loading dynamically imported module');
      if (!isFetchFailure) throw err;
      await new Promise((resolve) => window.setTimeout(resolve, 250));
      const mod = await loader();
      return { default: mod[key] as ComponentType<Record<string, never>> };
    }
  });
}

const HomeDashboard = lazyNamed(() => import('./modules/dashboard/HomeDashboard'), 'HomeDashboard');
const TenantsPage = lazyNamed(() => import('./modules/platform/TenantsPage'), 'TenantsPage');
const CreateTenantWizard = lazyNamed(() => import('./modules/platform/CreateTenantWizard'), 'CreateTenantWizard');
const IsolationSelfTestPage = lazyNamed(() => import('./modules/platform/IsolationSelfTestPage'), 'IsolationSelfTestPage');
const DemoAccessManagementPage = lazyNamed(() => import('./modules/platform/DemoAccessManagementPage'), 'DemoAccessManagementPage');
const DemoPanelSelectorPage = lazyNamed(() => import('./modules/demo/DemoPanelSelectorPage'), 'DemoPanelSelectorPage');
const OrganizationPage = lazyNamed(() => import('./modules/admin/OrganizationPage'), 'OrganizationPage');
const UsersRolesPage = lazyNamed(() => import('./modules/admin/UsersRolesPage'), 'UsersRolesPage');
const ServicesPricingPage = lazyNamed(() => import('./modules/admin/ServicesPricingPage'), 'ServicesPricingPage');
const NumberingLetterheadPage = lazyNamed(() => import('./modules/admin/NumberingLetterheadPage'), 'NumberingLetterheadPage');
const SetupChecklistPage = lazyNamed(() => import('./modules/admin/SetupChecklistPage'), 'SetupChecklistPage');
const AuditViewerPage = lazyNamed(() => import('./modules/governance/AuditViewerPage'), 'AuditViewerPage');
const BreakGlassQueuePage = lazyNamed(() => import('./modules/governance/BreakGlassQueuePage'), 'BreakGlassQueuePage');
const ComplianceHardeningPage = lazyNamed(() => import('./modules/compliance/ComplianceHardeningPage'), 'ComplianceHardeningPage');
const PatientDirectoryPage = lazyNamed(() => import('./modules/patients/PatientDirectoryPage'), 'PatientDirectoryPage');
const Patient360Page = lazyNamed(() => import('./modules/patients/Patient360Page'), 'Patient360Page');
const AppointmentsOpdPage = lazyNamed(() => import('./modules/opd/AppointmentsOpdPage'), 'AppointmentsOpdPage');
const DoctorSchedulesPage = lazyNamed(() => import('./modules/opd/DoctorSchedulesPage'), 'DoctorSchedulesPage');
const WaitingRoomBoardPage = lazyNamed(() => import('./modules/opd/WaitingRoomBoardPage'), 'WaitingRoomBoardPage');
const DigitalWaitingRoomPage = lazyNamed(() => import('./modules/opd/DigitalWaitingRoomPage'), 'DigitalWaitingRoomPage');
const HospitalBrandingIntegrationsPage = lazyNamed(() => import('./modules/admin/HospitalBrandingIntegrationsPage'), 'HospitalBrandingIntegrationsPage');
const OpdReportsPage = lazyNamed(() => import('./modules/opd/OpdReportsPage'), 'OpdReportsPage');
const DoctorHomePage = lazyNamed(() => import('./modules/emr/DoctorHomePage'), 'DoctorHomePage');
const EncounterWorkspacePage = lazyNamed(() => import('./modules/emr/EncounterWorkspacePage'), 'EncounterWorkspacePage');
const ResultsInboxPage = lazyNamed(() => import('./modules/emr/ResultsInboxPage'), 'ResultsInboxPage');
const EmrTemplatesPage = lazyNamed(() => import('./modules/admin/EmrTemplatesPage'), 'EmrTemplatesPage');
const PublicRxVerifyPage = lazyNamed(() => import('./modules/emr/PublicRxVerifyPage'), 'PublicRxVerifyPage');
const LabWorkspacePage = lazyNamed(() => import('./modules/lis/LabWorkspacePage'), 'LabWorkspacePage');
const PublicLabVerifyPage = lazyNamed(() => import('./modules/lis/PublicLabVerifyPage'), 'PublicLabVerifyPage');
const PharmacyPage = lazyNamed(() => import('./modules/pharmacy/PharmacyPage'), 'PharmacyPage');
const StorePage = lazyNamed(() => import('./modules/store/StorePage'), 'StorePage');
const BillingPage = lazyNamed(() => import('./modules/billing/BillingPage'), 'BillingPage');
const InsuranceTpaPage = lazyNamed(() => import('./modules/insurance/InsuranceTpaPage'), 'InsuranceTpaPage');
const IpdWardPage = lazyNamed(() => import('./modules/ipd/IpdWardPage'), 'IpdWardPage');
const ErWorkspacePage = lazyNamed(() => import('./modules/er/ErWorkspacePage'), 'ErWorkspacePage');
const IcuDashboardPage = lazyNamed(() => import('./modules/icu/IcuDashboardPage'), 'IcuDashboardPage');
const OtWorkspacePage = lazyNamed(() => import('./modules/ot/OtWorkspacePage'), 'OtWorkspacePage');
const RadiologyPage = lazyNamed(() => import('./modules/radiology/RadiologyPage'), 'RadiologyPage');
const BloodBankPage = lazyNamed(() => import('./modules/support/BloodBankPage'), 'BloodBankPage');
const CssdPage = lazyNamed(() => import('./modules/support/CssdPage'), 'CssdPage');
const DietaryPage = lazyNamed(() => import('./modules/support/DietaryPage'), 'DietaryPage');
const HousekeepingPage = lazyNamed(() => import('./modules/support/HousekeepingPage'), 'HousekeepingPage');
const BiomedicalPage = lazyNamed(() => import('./modules/support/BiomedicalPage'), 'BiomedicalPage');
const AmbulancePage = lazyNamed(() => import('./modules/support/AmbulancePage'), 'AmbulancePage');
const MortuaryPage = lazyNamed(() => import('./modules/support/MortuaryPage'), 'MortuaryPage');
const InfectionControlPage = lazyNamed(() => import('./modules/support/InfectionControlPage'), 'InfectionControlPage');
const QualityPage = lazyNamed(() => import('./modules/support/QualityPage'), 'QualityPage');
const GrievancePage = lazyNamed(() => import('./modules/support/GrievancePage'), 'GrievancePage');
const HrPayrollPage = lazyNamed(() => import('./modules/support/HrPayrollPage'), 'HrPayrollPage');
const PatientPortalPage = lazyNamed(() => import('./modules/portal/PatientPortalPage'), 'PatientPortalPage');
const OwnerAnalyticsPage = lazyNamed(() => import('./modules/analytics/OwnerAnalyticsPage'), 'OwnerAnalyticsPage');
const DataQualityPage = lazyNamed(() => import('./modules/analytics/DataQualityPage'), 'DataQualityPage');
const AiAssistantPage = lazyNamed(() => import('./modules/ai/AiAssistantPage'), 'AiAssistantPage');
const TelemedicinePage = lazyNamed(() => import('./modules/telemedicine/TelemedicinePage'), 'TelemedicinePage');
const PublicBookingPage = lazyNamed(() => import('./modules/public/PublicBookingPage'), 'PublicBookingPage');
const PublicAppointmentTrackPage = lazyNamed(() => import('./modules/public/PublicAppointmentTrackPage'), 'PublicAppointmentTrackPage');
const GuestConsultRoomPage = lazyNamed(() => import('./modules/public/GuestConsultRoomPage'), 'GuestConsultRoomPage');
const EcosystemShowcasePage = lazyNamed(() => import('./modules/ecosystem/EcosystemShowcasePage'), 'EcosystemShowcasePage');
const TrainingAcademyPage = lazyNamed(() => import('./modules/training/TrainingAcademyPage'), 'TrainingAcademyPage');
const ExhibitionModePage = lazyNamed(() => import('./modules/exhibition/ExhibitionModePage'), 'ExhibitionModePage');

function ProtectedRoute({
  permission,
  superAdminOnly,
  children,
}: {
  permission?: PermissionCode;
  superAdminOnly?: boolean;
  children: ReactNode;
}) {
  const location = useLocation();
  const { session, can } = useAuthStore();
  if (!session) {
    if (location.pathname.startsWith('/demo')) {
      return <Navigate to="/demo-login" replace />;
    }
    return <Navigate to="/login" replace />;
  }
  if (superAdminOnly && (!session.isSuperAdmin || session.isDemoAccess)) {
    return (
      <NoAccessPage
        requiredPermission={
          session.isDemoAccess
            ? 'You do not have permission to access this demo panel.'
            : 'Platform Super Admin'
        }
      />
    );
  }
  if (session.isDemoAccess) {
    if (!isRouteAllowedForDemoPanels(location.pathname, session.demoAllowedPanels, session.demoActivePanel)) {
      return <NoAccessPage requiredPermission="You do not have permission to access this demo panel." />;
    }
  }
  if (permission && !can(permission)) {
    return (
      <NoAccessPage
        requiredPermission={
          session.isDemoAccess
            ? 'You do not have permission to access this demo panel.'
            : permission
        }
      />
    );
  }
  return <>{children}</>;
}

function ShellLayout() {
  return (
    <AppShell>
      <Suspense fallback={<LoadingState />}>
        <Outlet />
      </Suspense>
    </AppShell>
  );
}

export default function App() {
  const session = useAuthStore((s) => s.session);

  if (!session) {
    return (
      <BrowserRouter>
        <Suspense fallback={<LoadingState />}>
          <Routes>
            <Route path="/verify/rx/:token" element={<PublicRxVerifyPage />} />
            <Route path="/verify/lab/:token" element={<PublicLabVerifyPage />} />
            <Route path="/book" element={<PublicBookingPage />} />
            <Route path="/book/:hospitalId" element={<PublicBookingPage />} />
            <Route path="/track/:token" element={<PublicAppointmentTrackPage />} />
            <Route path="/guest-consult/:token" element={<GuestConsultRoomPage />} />
            <Route path="/consult/join/:token" element={<GuestConsultRoomPage />} />
            <Route path="/consultation/join" element={<GuestConsultRoomPage />} />
            <Route path="/teleconsult/patient/:token" element={<GuestConsultRoomPage />} />
            <Route path="/demo-login" element={<DemoLoginPage />} />
            <Route path="/demo" element={<Navigate to="/demo-login" replace />} />
            <Route path="/demo/*" element={<Navigate to="/demo-login" replace />} />
            <Route path="/demo-panel/*" element={<Navigate to="/demo-login" replace />} />
            <Route
              path="/ecosystem"
              element={
                <div className="min-h-screen bg-slate-50 p-4 sm:p-6">
                  <div className="mx-auto max-w-7xl">
                    <EcosystemShowcasePage />
                  </div>
                </div>
              }
            />
            <Route path="/exhibition" element={<ExhibitionModePage />} />
            <Route path="*" element={<LoginPage />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    );
  }

  if (session.passwordResetRequired) {
    return <ForcePasswordChangePage />;
  }

  return (
    <BrowserRouter>
      <Suspense fallback={<LoadingState />}>
        <Routes>
          {/* Public zero-PHI QR verification route */}
          <Route path="/verify/rx/:token" element={<PublicRxVerifyPage />} />
          <Route path="/verify/lab/:token" element={<PublicLabVerifyPage />} />
          <Route path="/book" element={<PublicBookingPage />} />
          <Route path="/book/:hospitalId" element={<PublicBookingPage />} />
          <Route path="/track/:token" element={<PublicAppointmentTrackPage />} />
          <Route path="/guest-consult/:token" element={<GuestConsultRoomPage />} />
          <Route path="/consult/join/:token" element={<GuestConsultRoomPage />} />
          <Route path="/consultation/join" element={<GuestConsultRoomPage />} />
          <Route path="/teleconsult/patient/:token" element={<GuestConsultRoomPage />} />

          {/* Full-screen TV & Exhibition kiosk routes outside AppShell */}
          <Route path="/exhibition" element={<ExhibitionModePage />} />
          <Route
            path="/opd/waiting-board"
            element={
              <ProtectedRoute permission="appointments.view">
                <WaitingRoomBoardPage />
              </ProtectedRoute>
            }
          />

          {/* Standard Workspace Shell Routes */}
          <Route element={<ShellLayout />}>
            <Route
              path="/"
              element={
                session.isDemoAccess ? (
                  (session.demoAllowedPanels?.length ?? 0) === 1 ? (
                    <Navigate
                      to={
                        getDemoPanelById(session.demoAllowedPanels?.[0])?.defaultRoute ||
                        '/demo/panels'
                      }
                      replace
                    />
                  ) : (
                    <Navigate to="/demo/panels" replace />
                  )
                ) : session.activeRoleCode === 'patient_portal' ? (
                  <Navigate to="/portal" replace />
                ) : (
                  <HomeDashboard />
                )
              }
            />
            <Route
              path="/demo/panels"
              element={
                <ProtectedRoute>
                  <DemoPanelSelectorPage />
                </ProtectedRoute>
              }
            />
            <Route path="/demo-login" element={<Navigate to={session.isDemoAccess ? '/demo/panels' : '/'} replace />} />

            {/* Step 2: Patients & OPD */}
            <Route
              path="/patients"
              element={
                <ProtectedRoute permission="patients.view">
                  <PatientDirectoryPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/patients/:patientId"
              element={
                <ProtectedRoute permission="patients.view">
                  <Patient360Page />
                </ProtectedRoute>
              }
            />
            <Route
              path="/opd/appointments"
              element={
                <ProtectedRoute permission="appointments.view">
                  <AppointmentsOpdPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/opd/schedules"
              element={
                <ProtectedRoute permission="appointments.view">
                  <DoctorSchedulesPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/waiting-room"
              element={
                <ProtectedRoute>
                  <DigitalWaitingRoomPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/opd/reports"
              element={
                <ProtectedRoute permission="opd_reports.view">
                  <OpdReportsPage />
                </ProtectedRoute>
              }
            />

            {/* Step 3: Clinical EMR & E-Prescription */}
            <Route
              path="/emr/home"
              element={
                <ProtectedRoute permission="clinical_notes.view">
                  <DoctorHomePage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/emr/encounter/:appointmentId"
              element={
                <ProtectedRoute permission="clinical_notes.view">
                  <EncounterWorkspacePage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/emr/results"
              element={
                <ProtectedRoute permission="lab.view">
                  <ResultsInboxPage />
                </ProtectedRoute>
              }
            />

            {/* Step 4: Laboratory (LIS), Pharmacy, and Central Store */}
            <Route
              path="/lis"
              element={
                <ProtectedRoute permission="lab.view">
                  <LabWorkspacePage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/pharmacy"
              element={
                <ProtectedRoute permission="pharmacy.view">
                  <PharmacyPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/store"
              element={
                <ProtectedRoute permission="store.view">
                  <StorePage />
                </ProtectedRoute>
              }
            />

            {/* Step 5: Billing, Revenue Cycle & Insurance/TPA */}
            <Route
              path="/billing"
              element={
                <ProtectedRoute permission="billing.view">
                  <BillingPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/insurance"
              element={
                <ProtectedRoute permission="insurance.view">
                  <InsuranceTpaPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/ipd"
              element={
                <ProtectedRoute permission="ipd.view">
                  <IpdWardPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/er"
              element={
                <ProtectedRoute permission="er.view">
                  <ErWorkspacePage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/icu"
              element={
                <ProtectedRoute permission="icu.view">
                  <IcuDashboardPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/ot"
              element={
                <ProtectedRoute permission="ot.view">
                  <OtWorkspacePage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/radiology"
              element={
                <ProtectedRoute permission="radiology.view">
                  <RadiologyPage />
                </ProtectedRoute>
              }
            />

            {/* Step 8: Support Departments */}
            <Route path="/support/blood-bank" element={<ProtectedRoute permission="blood_bank.view"><BloodBankPage /></ProtectedRoute>} />
            <Route path="/support/cssd" element={<ProtectedRoute permission="cssd.view"><CssdPage /></ProtectedRoute>} />
            <Route path="/support/dietary" element={<ProtectedRoute permission="dietary.view"><DietaryPage /></ProtectedRoute>} />
            <Route path="/support/housekeeping" element={<ProtectedRoute permission="housekeeping.view"><HousekeepingPage /></ProtectedRoute>} />
            <Route path="/support/biomedical" element={<ProtectedRoute permission="biomedical.view"><BiomedicalPage /></ProtectedRoute>} />
            <Route path="/support/ambulance" element={<ProtectedRoute permission="ambulance.view"><AmbulancePage /></ProtectedRoute>} />
            <Route path="/support/mortuary" element={<ProtectedRoute permission="mortuary.view"><MortuaryPage /></ProtectedRoute>} />
            <Route path="/support/infection-control" element={<ProtectedRoute permission="infection_control.view"><InfectionControlPage /></ProtectedRoute>} />
            <Route path="/support/quality" element={<ProtectedRoute permission="quality.view"><QualityPage /></ProtectedRoute>} />
            <Route path="/support/grievance" element={<ProtectedRoute permission="grievance.view"><GrievancePage /></ProtectedRoute>} />
            <Route path="/support/hr-payroll" element={<ProtectedRoute permission="hr_payroll.view"><HrPayrollPage /></ProtectedRoute>} />

            {/* Step 9 & 9B: Patient Portal, Owner Analytics, Data Quality, Assistive AI, Telemedicine */}
            <Route path="/portal" element={<ProtectedRoute permission="patient_portal.view"><PatientPortalPage /></ProtectedRoute>} />
            <Route path="/telemedicine" element={<ProtectedRoute permission="telemedicine.view"><TelemedicinePage /></ProtectedRoute>} />
            <Route path="/teleconsult/doctor/:appointmentId" element={<ProtectedRoute permission="telemedicine.view"><TelemedicinePage /></ProtectedRoute>} />
            <Route path="/analytics/owner" element={<ProtectedRoute permission="owner_analytics.view"><OwnerAnalyticsPage /></ProtectedRoute>} />
            <Route path="/analytics/data-quality" element={<ProtectedRoute permission="data_quality.view"><DataQualityPage /></ProtectedRoute>} />
            <Route path="/ai-assistant" element={<ProtectedRoute permission="ai_assistant.view"><AiAssistantPage /></ProtectedRoute>} />
            <Route path="/ecosystem" element={<EcosystemShowcasePage />} />
            <Route path="/training" element={<TrainingAcademyPage />} />

            {/* Platform Super Admin Routes */}
            <Route
              path="/platform/tenants"
              element={
                <ProtectedRoute permission="platform_tenants.view" superAdminOnly>
                  <TenantsPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/platform/create-tenant"
              element={
                <ProtectedRoute permission="platform_tenants.create" superAdminOnly>
                  <CreateTenantWizard />
                </ProtectedRoute>
              }
            />
            <Route
              path="/platform/isolation-test"
              element={
                <ProtectedRoute permission="platform_isolation.view" superAdminOnly>
                  <IsolationSelfTestPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/platform/demo-access"
              element={
                <ProtectedRoute permission="platform_tenants.view" superAdminOnly>
                  <DemoAccessManagementPage />
                </ProtectedRoute>
              }
            />

            {/* Hospital Admin Routes */}
            <Route
              path="/admin/organization"
              element={
                <ProtectedRoute permission="hospitals.view">
                  <OrganizationPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/admin/users-roles"
              element={
                <ProtectedRoute permission="users.view">
                  <UsersRolesPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/admin/services"
              element={
                <ProtectedRoute permission="services.view">
                  <ServicesPricingPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/admin/numbering"
              element={
                <ProtectedRoute permission="numbering.view">
                  <NumberingLetterheadPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/admin/branding"
              element={
                <ProtectedRoute permission="hospitals.view">
                  <HospitalBrandingIntegrationsPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/admin/emr-templates"
              element={
                <ProtectedRoute permission="emr_templates.update">
                  <EmrTemplatesPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/admin/checklist"
              element={
                <ProtectedRoute permission="hospitals.view">
                  <SetupChecklistPage />
                </ProtectedRoute>
              }
            />

            {/* Governance & Compliance Routes */}
            <Route
              path="/governance/compliance"
              element={
                <ProtectedRoute permission="compliance_hardening.view">
                  <ComplianceHardeningPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/governance/audit"
              element={
                <ProtectedRoute permission="audit.view">
                  <AuditViewerPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/governance/break-glass"
              element={
                <ProtectedRoute permission="break_glass.view">
                  <BreakGlassQueuePage />
                </ProtectedRoute>
              }
            />

            <Route path="*" element={<NoAccessPage />} />
          </Route>
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
