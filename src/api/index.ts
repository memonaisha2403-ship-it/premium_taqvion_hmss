export { authApi } from './auth';
export { tenantsApi } from './tenants';
export { hospitalAdminApi } from './hospitalAdmin';
export { servicesApi } from './services';
export { auditApi } from './audit';
export { breakGlassApi } from './breakGlass';
export { patientsApi } from './patients';
export {
  patientQrApi,
  buildPatientQrPayload,
  extractPatientQrToken,
  generateOpaquePatientQrToken,
} from './patientQr';
export {
  digitalPresenceApi,
  buildDefaultDigitalPresenceSections,
  reorderDigitalPresenceSections,
} from './digitalPresence';
export { trainingAcademyApi } from './trainingAcademy';
export { opdApi, type RegisteredDoctorOption } from './opd';
export { emrApi } from './emr';
export { ordersApi } from './orders';
export { rxApi } from './rx';
export { lisApi } from './lis';
export { pharmacyApi } from './pharmacy';
export { storeApi } from './centralStore';
export { billingApi } from './billing';
export { revenueReportsApi } from './revenueReports';
export { insuranceApi } from './insurance';
export { ipdApi } from './ipd';
export { nursingApi } from './nursing';
export { erApi, icuApi } from './erIcu';
export { otApi, radiologyApi } from './otRadiology';
export { bloodBankApi, cssdApi, dietaryApi, housekeepingApi } from './supportClinical';
export {
  biomedicalApi,
  ambulanceApi,
  mortuaryApi,
  infectionControlApi,
  qualityApi,
  grievanceApi,
} from './supportOps';
export { hrPayrollApi, getLicenceCompliance } from './hrPayroll';
export { patientPortalApi } from './patientPortal';
export { analyticsApi } from './analytics';
export { dataQualityApi } from './dataQuality';
export { aiAssistant } from '../ai';
export { telemedicineApi } from './telemedicine';
export { waitingRoomApi, type WaitingRoomEntry, type WaitingRoomDoctorCard, type WaitingRoomDisplayStatus } from './waitingRoom';
export { complianceApi } from './compliance';
export { hasPermission } from './guard';
export {
  getDb,
  resetDbToSeed,
  clearDbCache,
  allocateNumber,
  DB_STORAGE_KEY,
  OPD_BROADCAST_CHANNEL,
} from './store';
export { setStorageAdapter, createMemoryStorageAdapter } from './storage';
export { ALL_PERMISSIONS, PERMISSION_ACTIONS, PERMISSION_RESOURCES, ROLE_TEMPLATES } from './permissions';

import { authApi } from './auth';
import { tenantsApi } from './tenants';
import { hospitalAdminApi } from './hospitalAdmin';
import { servicesApi } from './services';
import { auditApi } from './audit';
import { breakGlassApi } from './breakGlass';
import { patientsApi } from './patients';
import { patientQrApi } from './patientQr';
import { digitalPresenceApi } from './digitalPresence';
import { trainingAcademyApi } from './trainingAcademy';
import { opdApi } from './opd';
import { emrApi } from './emr';
import { ordersApi } from './orders';
import { rxApi } from './rx';
import { lisApi } from './lis';
import { pharmacyApi } from './pharmacy';
import { storeApi } from './centralStore';
import { billingApi } from './billing';
import { revenueReportsApi } from './revenueReports';
import { insuranceApi } from './insurance';
import { ipdApi } from './ipd';
import { nursingApi } from './nursing';
import { erApi, icuApi } from './erIcu';
import { otApi, radiologyApi } from './otRadiology';
import { bloodBankApi, cssdApi, dietaryApi, housekeepingApi } from './supportClinical';
import {
  biomedicalApi,
  ambulanceApi,
  mortuaryApi,
  infectionControlApi,
  qualityApi,
  grievanceApi,
} from './supportOps';
import { hrPayrollApi } from './hrPayroll';
import { patientPortalApi } from './patientPortal';
import { analyticsApi } from './analytics';
import { dataQualityApi } from './dataQuality';
import { aiAssistant } from '../ai';
import { telemedicineApi } from './telemedicine';
import { waitingRoomApi } from './waitingRoom';
import { complianceApi } from './compliance';

export const api = {
  auth: authApi,
  tenants: tenantsApi,
  admin: hospitalAdminApi,
  services: servicesApi,
  audit: auditApi,
  breakGlass: breakGlassApi,
  patients: patientsApi,
  patientQr: patientQrApi,
  digitalPresence: digitalPresenceApi,
  trainingAcademy: trainingAcademyApi,
  opd: opdApi,
  emr: emrApi,
  orders: ordersApi,
  rx: rxApi,
  lis: lisApi,
  pharmacy: pharmacyApi,
  store: storeApi,
  billing: billingApi,
  revenue: revenueReportsApi,
  insurance: insuranceApi,
  ipd: ipdApi,
  nursing: nursingApi,
  er: erApi,
  icu: icuApi,
  ot: otApi,
  radiology: radiologyApi,
  bloodBank: bloodBankApi,
  cssd: cssdApi,
  dietary: dietaryApi,
  housekeeping: housekeepingApi,
  biomedical: biomedicalApi,
  ambulance: ambulanceApi,
  mortuary: mortuaryApi,
  infectionControl: infectionControlApi,
  quality: qualityApi,
  grievance: grievanceApi,
  hrPayroll: hrPayrollApi,
  patientPortal: patientPortalApi,
  analytics: analyticsApi,
  dataQuality: dataQualityApi,
  ai: aiAssistant,
  telemedicine: telemedicineApi,
  waitingRoom: waitingRoomApi,
  compliance: complianceApi,
};
