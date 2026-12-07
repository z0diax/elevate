import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LoginScreen } from '../src/components/auth/LoginScreen';
import { NomineeSignupScreen } from '../src/components/auth/NomineeSignupScreen';
import { ChangePasswordScreen } from '../src/components/auth/ChangePasswordScreen';
import { AdminDashboard } from '../src/components/dashboards/AdminDashboard';
import { DeliberationDashboard } from '../src/components/dashboards/DeliberationDashboard';
import { ReportsView } from '../src/components/reports/ReportsView';
import { CertificateTemplateView } from '../src/components/reports/CertificateTemplateView';
import { AwardsCatalogView } from '../src/components/awards/AwardsCatalogView';
import { AuditLogsView } from '../src/components/audit/AuditLogsView';
import { Header } from '../src/components/common/Header';
import { Sidebar } from '../src/components/common/Sidebar';
import { Application, ApplicationHistory, Award, Office, UserProfile } from '../src/types';
import { praiseService } from '../src/lib/api';
import { DEFAULT_CERTIFICATE_TEMPLATE_SETTINGS } from '../src/lib/certificateTemplate';

const offices: Office[] = Array.from({ length: 12 }, (_, index) => ({
  id: `office-${index}`, code: `OFF${index}`, name: index === 0 ? 'City Government Department of Community Development and Public Services' : `Test Department ${index}`,
  head_name: 'Department Head With A Long Name', head_title: 'Department Administrator', is_active: true,
}));
const currentUser: UserProfile = { id: 'admin', full_name: 'Test Administrator', email: 'administrator@example.invalid', role: 'ADMINISTRATOR' };
const users: UserProfile[] = [currentUser, { id: 'head', full_name: 'Department Head With A Long Name', email: `${'longemail'.repeat(10)}@example.invalid`, role: 'HEAD_OF_OFFICE', office_ids: ['office-0', 'office-1'], office_id: 'office-0', office_names: offices.slice(0, 2).map(office => office.name) }];
const awards: Award[] = [{ id: 'award', name: 'Outstanding Public Service Award', code: 'OPS', description: 'Award description', award_year: 2026, min_qualifying_score: 85, is_active: true, criteria: [], document_requirements: [] }];
const applications = [{ id: 'application', application_number: 'PRAISE-2026-0001', nominee_name: 'Nominee With A Long Name', position_title: 'Senior Public Services Officer', award_id: 'award', award_name: awards[0].name, office_id: offices[0].id, office_name: offices[0].name, status: 'For Endorsement', processing_stage: 'Endorsement', created_at: '2026-11-09', updated_at: '2026-11-09', documents: [], evaluations: [], evaluator_assignments: [] }] as unknown as Application[];
const conferralAwards: Award[] = [
  { ...awards[0], id: 'frontliner', code: 'FRONT', name: 'Best Frontliner' },
  awards[0],
  { ...awards[0], id: 'spot', code: 'SPOT', name: 'On-the-Spot Award', is_on_the_spot: true },
];
const conferralRows: Application[] = [
  ['frontliner', '0101', 'Alex Rivera', 98.45, 'Awarded'],
  ['frontliner', '0102', 'Jordan Reyes', 95.68, 'Approved'],
  ['award', '0103', 'Morgan Santos', 99.2, 'Approved'],
  ['award', '0104', 'Casey Flores', 91.35, 'Approved'],
  ['spot', '0105', 'Taylor Garcia', 96, 'Awarded'],
  ['spot', '0106', 'Sam Cruz', 88.4, 'Approved'],
  ['retired', '0107', 'Jamie Bautista', 94, 'Awarded'],
  ['retired', '0108', 'Drew Ramos', 89, 'Approved'],
].map(([category, reference, nominee, score, status]) => ({
  ...applications[0],
  id: String(reference),
  application_number: `PRAISE-2026-${reference}`,
  award_id: String(category),
  award_name: conferralAwards.find(award => award.id === category)?.name ?? 'Retired Service Award',
  award_is_on_the_spot: category === 'spot',
  award_year: 2026,
  office_name: 'City Public Services Office',
  nominee_name: String(nominee),
  final_weighted_score: Number(score),
  status: status as Application['status'],
  processing_stage: status === 'Awarded' ? 'Awarded' : 'Final Decision',
  deliberation_decision: 'Approved',
  deliberation_remarks: 'Approved by the PRAISE Committee following evaluation.',
  award_date: status === 'Awarded' ? '2026-12-01' : undefined,
  archived_at: reference === '0101' ? '2026-12-03' : undefined,
  evaluator_assignments: [1, 2, 3].map(sequence => ({
    id: `assignment-${reference}-${sequence}`, application_id: String(reference), evaluator_id: `evaluator-${sequence}`,
    route_id: 'synthetic-route', sequence_no: sequence, status: 'Completed',
    assigned_at: '2026-11-01', completed_at: '2026-11-15',
  })),
}));
const noop = async () => {};
const auditRecords: ApplicationHistory[] = Array.from({ length: 101 }, (_, index) => ({
  id: `audit-${index}`, application_id: 'application', user_id: currentUser.id,
  user_name: currentUser.full_name, user_role: currentUser.role, action: 'Nomination revision authorized',
  new_status: 'Returned for Revision', created_at: '2026-11-09',
  remarks: 'Replace the incomplete attachment and verify the signed records. ' + 'GovernmentRecord2026'.repeat(10),
}));
praiseService.getNomineeRegistrationOffices = async () => offices.map(({ id, name }) => ({ id, name }));

function Fixture() {
  const view = new URLSearchParams(location.search).get('view') || 'login';
  const [section, setSection] = useState<'overview' | 'awards' | 'offices' | 'users'>(view === 'offices' || view === 'users' || view === 'awards' ? view : 'overview');
  const [menuOpen, setMenuOpen] = useState(window.matchMedia('(min-width: 1024px)').matches);
  const [applicationRows, setApplicationRows] = useState(applications);
  const [rankedRows, setRankedRows] = useState(conferralRows);
  const conferralRequests = useRef(0);
  praiseService.conferAward = async id => {
    const previous = rankedRows.find(row => row.id === id)!;
    const awarded: Application = { ...previous, status: 'Awarded', processing_stage: 'Awarded', award_date: '2026-12-07' };
    await new Promise<void>(resolve => Object.assign(window, {
      conferralRequested: id, conferralRequests: ++conferralRequests.current, completeConferral: resolve,
    }));
    setRankedRows(rows => rows.map(row => row.id === id ? awarded : row));
    return awarded;
  };
  praiseService.setNominationArchived = async (id, archived) => {
    setApplicationRows(rows => rows.map(row => row.id === id ? { ...row, archived_at: archived ? '2026-11-24 09:00:00' : undefined } : row));
  };
  if (view === 'login') return <LoginScreen isSubmitting={false} onLogin={async () => { Object.assign(window, { didLogin: true }); }} onNavigateToSignup={() => {}} />;
  if (view === 'signup') return <NomineeSignupScreen isSubmitting={false} onSignup={async (...payload) => { Object.assign(window, { signupPayload: payload }); }} onNavigateToLogin={() => {}} />;
  if (view === 'password') return <ChangePasswordScreen onChangePassword={noop} onLogout={noop} />;
  const currentTab = view === 'deliberation' ? 'deliberation' : 'users-management';
  return <div className="min-h-screen bg-slate-50">
    <Sidebar currentTab={currentTab} userRole={currentUser.role} currentUser={currentUser} isOpen={menuOpen} onClose={() => setMenuOpen(false)} onSelectTab={tab => Object.assign(window, { navigation: tab })} counts={{ pendingEndorsement: 1, pendingVerification: 0, pendingEvaluation: 0, forDeliberation: 0, myApplications: 0 }} />
    <div className={menuOpen ? "lg:pl-64" : ""}>
    <Header currentUser={currentUser} currentTab={currentTab} notifications={[{ id: 'notification', user_id: currentUser.id, title: 'Test notification', message: 'A nomination is ready for review. ' + 'AdministrativeReference2026'.repeat(6), is_read: false, created_at: '2026-11-09', link_tab: 'all-applications' }]} onToggleSidebar={() => setMenuOpen(open => !open)} isSidebarOpen={menuOpen} onNavigateToTab={tab => Object.assign(window, { navigation: tab })} onLogout={noop} onMarkAllNotificationsRead={noop} onMarkNotificationRead={noop} />
    <main className="mx-auto w-full max-w-7xl p-3 sm:p-6 lg:p-8">
      {view === 'deliberation' ? <DeliberationDashboard applications={rankedRows} awards={conferralAwards} users={users} currentUser={currentUser} onRefreshData={noop} /> :
        view === 'reports' ? <ReportsView applications={applications} awards={awards} offices={offices} onNavigateToCertificateTemplate={() => {}} /> :
        view === 'audit' ? <AuditLogsView logs={auditRecords} /> :
        view === 'catalog' ? <AwardsCatalogView awards={awards} onSelectAwardForNomination={() => {}} /> :
        view === 'certificate' ? <CertificateTemplateView applications={applications} awards={awards} certificateTemplateSettings={DEFAULT_CERTIFICATE_TEMPLATE_SETTINGS} onSaveCertificateTemplate={noop} onNavigateBack={() => {}} /> :
        <AdminDashboard applications={applicationRows} awards={awards} offices={offices} users={users} currentUser={currentUser} initialSubTab={section} onRefreshData={noop} onNavigateToNomination={() => {}} onSelectAdminSection={setSection} />}
    </main>
    </div>
  </div>;
}

createRoot(document.getElementById('root')!).render(<Fixture />);
