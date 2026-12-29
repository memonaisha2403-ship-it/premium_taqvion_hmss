import { NavLink } from 'react-router-dom';
import {
  Activity,
  Ambulance,
  Award,
  BarChart3,
  BedDouble,
  Biohazard,
  Bot,
  Building2,
  CalendarClock,
  CalendarDays,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Database,
  Droplets,
  FileBadge,
  FileCog,
  FileText,
  Flame,
  FlaskConical,
  GraduationCap,
  Home,
  IndianRupee,
  KeyRound,
  LayoutGrid,
  Maximize2,
  MessageSquareWarning,
  Microscope,
  MonitorPlay,
  Network,
  Pill,
  PlusCircle,
  Receipt,
  Scan,
  Scissors,
  ShieldAlert,
  ShieldCheck,
  Siren,
  Smartphone,
  Sparkles,
  Stethoscope,
  TrendingUp,
  UserSearch,
  Users,
  Utensils,
  Video,
  Warehouse,
  X,
} from 'lucide-react';
import { useAuthStore } from '../../store/useAuthStore';
import type { PermissionCode } from '../../types/auth';
import { t } from '../../i18n/translations';
import { isRouteAllowedForDemoPanels } from '../../data/demoPanels';
import { HospitalBrandMark } from '../common/HospitalBrandMark';

interface NavItem {
  to: string;
  labelKey: Parameters<typeof t>[1];
  icon: typeof Home;
  permission?: PermissionCode;
  superAdminOnly?: boolean;
  hideForRoles?: string[];
}

interface NavGroup {
  groupKey: Parameters<typeof t>[1];
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    groupKey: 'navOperations',
    items: [
      { to: '/', labelKey: 'navHome', icon: Home, hideForRoles: ['patient_portal'] },
      { to: '/patients', labelKey: 'navPatientSearch', icon: UserSearch, permission: 'patients.view' },
      { to: '/opd/appointments', labelKey: 'navOpdAppointments', icon: CalendarDays, permission: 'appointments.view' },
      { to: '/opd/schedules', labelKey: 'navDoctorSchedules', icon: CalendarClock, permission: 'appointments.view' },
      { to: '/waiting-room', labelKey: 'navDigitalWaitingRoom', icon: MonitorPlay, permission: 'appointments.view', hideForRoles: ['patient_portal'] },
      { to: '/opd/waiting-board', labelKey: 'navWaitingBoard', icon: MonitorPlay, permission: 'appointments.view', hideForRoles: ['patient_portal'] },
      { to: '/opd/reports', labelKey: 'navOpdReports', icon: BarChart3, permission: 'opd_reports.view' },
      { to: '/emr/home', labelKey: 'navDoctorHome', icon: Stethoscope, permission: 'clinical_notes.view' },
      { to: '/emr/results', labelKey: 'navResultsInbox', icon: FlaskConical, permission: 'lab.view' },
      { to: '/lis', labelKey: 'navLabLis', icon: Microscope, permission: 'lab.view' },
      { to: '/pharmacy', labelKey: 'navPharmacy', icon: Pill, permission: 'pharmacy.view' },
      { to: '/store', labelKey: 'navCentralStore', icon: Warehouse, permission: 'store.view' },
      { to: '/billing', labelKey: 'navBilling', icon: Receipt, permission: 'billing.view' },
      { to: '/insurance', labelKey: 'navInsuranceTpa', icon: ShieldCheck, permission: 'insurance.view' },
      { to: '/ipd', labelKey: 'navIpdNursing', icon: BedDouble, permission: 'ipd.view' },
      { to: '/er', labelKey: 'navEmergency', icon: Siren, permission: 'er.view' },
      { to: '/icu', labelKey: 'navIcu', icon: Activity, permission: 'icu.view' },
      { to: '/ot', labelKey: 'navOt', icon: Scissors, permission: 'ot.view' },
      { to: '/radiology', labelKey: 'navRadiology', icon: Scan, permission: 'radiology.view' },
      { to: '/portal', labelKey: 'navPatientPortal', icon: Smartphone, permission: 'patient_portal.view' },
      { to: '/telemedicine', labelKey: 'navTelemedicine', icon: Video, permission: 'telemedicine.view' },
      { to: '/analytics/owner', labelKey: 'navOwnerAnalytics', icon: TrendingUp, permission: 'owner_analytics.view' },
      { to: '/analytics/data-quality', labelKey: 'navDataQuality', icon: Database, permission: 'data_quality.view' },
      { to: '/ai-assistant', labelKey: 'navAiAssistant', icon: Bot, permission: 'ai_assistant.view' },
      { to: '/ecosystem', labelKey: 'navEcosystem', icon: Network, hideForRoles: ['patient_portal'] },
      { to: '/training', labelKey: 'navTrainingAcademy', icon: GraduationCap, hideForRoles: ['patient_portal'] },
      { to: '/exhibition', labelKey: 'navExhibitionMode', icon: Maximize2, hideForRoles: ['patient_portal'] },
    ],
  },
  {
    groupKey: 'navSupport',
    items: [
      { to: '/support/blood-bank', labelKey: 'navBloodBank', icon: Droplets, permission: 'blood_bank.view' },
      { to: '/support/cssd', labelKey: 'navCssd', icon: Flame, permission: 'cssd.view' },
      { to: '/support/dietary', labelKey: 'navDietary', icon: Utensils, permission: 'dietary.view' },
      { to: '/support/housekeeping', labelKey: 'navHousekeeping', icon: Sparkles, permission: 'housekeeping.view' },
      { to: '/support/biomedical', labelKey: 'navBiomedical', icon: Cpu, permission: 'biomedical.view' },
      { to: '/support/ambulance', labelKey: 'navAmbulance', icon: Ambulance, permission: 'ambulance.view' },
      { to: '/support/mortuary', labelKey: 'navMortuary', icon: FileBadge, permission: 'mortuary.view' },
      { to: '/support/infection-control', labelKey: 'navInfectionControl', icon: Biohazard, permission: 'infection_control.view' },
      { to: '/support/quality', labelKey: 'navQuality', icon: Award, permission: 'quality.view' },
      { to: '/support/grievance', labelKey: 'navGrievance', icon: MessageSquareWarning, permission: 'grievance.view' },
      { to: '/support/hr-payroll', labelKey: 'navHrPayroll', icon: Users, permission: 'hr_payroll.view' },
    ],
  },
  {
    groupKey: 'navPlatform',
    items: [
      { to: '/platform/tenants', labelKey: 'navTenants', icon: LayoutGrid, permission: 'platform_tenants.view', superAdminOnly: true },
      { to: '/platform/create-tenant', labelKey: 'navCreateTenant', icon: PlusCircle, permission: 'platform_tenants.create', superAdminOnly: true },
      { to: '/platform/isolation-test', labelKey: 'navIsolationTest', icon: ShieldCheck, permission: 'platform_isolation.view', superAdminOnly: true },
      { to: '/platform/demo-access', labelKey: 'navDemoAccess', icon: KeyRound, permission: 'platform_tenants.view', superAdminOnly: true },
    ],
  },
  {
    groupKey: 'navHospitalAdmin',
    items: [
      { to: '/admin/organization', labelKey: 'navOrganization', icon: Building2, permission: 'hospitals.view' },
      { to: '/admin/users-roles', labelKey: 'navUsersRoles', icon: Users, permission: 'users.view' },
      { to: '/admin/services', labelKey: 'navServicesPricing', icon: IndianRupee, permission: 'services.view' },
      { to: '/admin/numbering', labelKey: 'navNumberingLetterhead', icon: FileText, permission: 'numbering.view' },
      { to: '/admin/branding', labelKey: 'navHospitalBranding', icon: Sparkles, permission: 'hospitals.view' },
      { to: '/admin/emr-templates', labelKey: 'navEmrTemplates', icon: FileCog, permission: 'emr_templates.update' },
      { to: '/admin/checklist', labelKey: 'navSetupChecklist', icon: CheckSquare, permission: 'hospitals.view' },
    ],
  },
  {
    groupKey: 'navGovernance',
    items: [
      { to: '/governance/compliance', labelKey: 'navCompliance', icon: ShieldCheck, permission: 'compliance_hardening.view' },
      { to: '/governance/audit', labelKey: 'navAuditViewer', icon: FileText, permission: 'audit.view' },
      { to: '/governance/break-glass', labelKey: 'navBreakGlass', icon: ShieldAlert, permission: 'break_glass.view' },
    ],
  },
];

interface SidebarProps {
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export function Sidebar({ mobileOpen, onCloseMobile }: SidebarProps) {
  const { session, language, sidebarCollapsed, toggleSidebar, can } = useAuthStore();

  const visibleGroups = NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => {
      if (item.superAdminOnly && (!session?.isSuperAdmin || session?.isDemoAccess)) return false;
      if (session?.isDemoAccess) {
        if (item.to.startsWith('/platform')) return false;
        if (!isRouteAllowedForDemoPanels(item.to, session.demoAllowedPanels, session.demoActivePanel)) {
          return false;
        }
      }
      if (item.hideForRoles && session?.activeRoleCode && item.hideForRoles.includes(session.activeRoleCode)) {
        return false;
      }
      if (item.permission && !can(item.permission)) return false;
      return true;
    }),
  })).filter((g) => g.items.length > 0);

  const navContent = (
    <div className="flex h-full flex-col bg-[#020B2D] text-white">
      <div className="flex h-14 items-center justify-between border-b border-white/10 px-4">
        {session && !session.isSuperAdmin ? (
          <div className="overflow-hidden min-w-0">
            <HospitalBrandMark size="sm" showName={!sidebarCollapsed} nameClassName="text-white text-xs sm:text-sm" />
          </div>
        ) : (
          <div className="flex items-center gap-2.5 overflow-hidden">
            <svg className="h-7 w-7 shrink-0" viewBox="0 0 64 64" fill="none" aria-hidden="true">
              <rect width="64" height="64" rx="14" fill="#0F1D4A" />
              <path d="M27 15H37V27H49V37H37V49H27V37H15V27H27V15Z" fill="#12D9FF" />
            </svg>
            {!sidebarCollapsed && (
              <span className="text-sm font-bold tracking-tight whitespace-nowrap text-white">
                TAQVION HMS
              </span>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={toggleSidebar}
          aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          className="hidden lg:inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-300 hover:bg-white/10 hover:text-white cursor-pointer"
        >
          {sidebarCollapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
        </button>

        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
          className="lg:hidden inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-300 hover:bg-white/10 cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-2.5 py-4 space-y-5" aria-label="Main navigation">
        {visibleGroups.map((group) => (
          <div key={group.groupKey}>
            {!sidebarCollapsed && (
              <div className="px-2.5 mb-1.5 text-[11px] font-semibold tracking-wider text-slate-400">
                {t(language, group.groupKey)}
              </div>
            )}
            <ul className="space-y-1">
              {group.items.map((item) => {
                const Icon = item.icon;
                return (
                  <li key={item.to}>
                    <NavLink
                      to={item.to}
                      end={item.to === '/'}
                      onClick={onCloseMobile}
                      className={({ isActive }) =>
                        `flex items-center gap-3 rounded-lg px-3 min-h-[42px] text-xs sm:text-sm font-medium transition-colors whitespace-nowrap ${
                          isActive
                            ? 'bg-[#12D9FF]/15 text-[#12D9FF] border border-[#12D9FF]/40'
                            : 'text-slate-200 hover:bg-white/10 hover:text-white border border-transparent'
                        }`
                      }
                      title={sidebarCollapsed ? t(language, item.labelKey) : undefined}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      {!sidebarCollapsed && <span className="truncate">{t(language, item.labelKey)}</span>}
                    </NavLink>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      {!sidebarCollapsed && (
        <div className="border-t border-white/10 px-4 py-3 text-[11px] text-slate-400">
          <div>TAQVION AI &amp; Technology Agency</div>
          <div className="mt-0.5 text-slate-500">IST (UTC+05:30) · INR (₹)</div>
        </div>
      )}
    </div>
  );

  return (
    <>
      {/* Desktop sidebar */}
      <aside
        className={`no-print hidden lg:block shrink-0 transition-all duration-150 ${
          sidebarCollapsed ? 'w-[72px]' : 'w-[252px]'
        }`}
      >
        <div className="sticky top-0 h-screen">{navContent}</div>
      </aside>

      {/* Mobile slide-over sidebar */}
      {mobileOpen && (
        <div className="no-print fixed inset-0 z-50 flex lg:hidden">
          <div className="fixed inset-0 bg-[#020B2D]/60" onClick={onCloseMobile} />
          <div className="relative z-10 w-[264px] max-w-[85vw] h-full">{navContent}</div>
        </div>
      )}
    </>
  );
}
