import { hasAssignedOffice } from './lib/userOffices';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Application, ApplicationHistory, Award, CertificateTemplateSettings, InAppNotification, Office, UserProfile } from './types';
import { DEFAULT_CERTIFICATE_TEMPLATE_SETTINGS } from './lib/certificateTemplate';
import { pdfGenerator } from './lib/pdfGenerator';
import { praiseService } from './lib/api';
import { isAssignedEvaluator } from './lib/evaluatorAssignments';
import { Header } from './components/common/Header';
import { Sidebar } from './components/common/Sidebar';
import { NominationFormViewerModal } from './components/nomination/NominationFormViewerModal';
import { SubmitNominationView } from './components/nomination/SubmitNominationView';
import { AdminDashboard } from './components/dashboards/AdminDashboard';
import { SecretariatDashboard } from './components/dashboards/SecretariatDashboard';
import { HeadOfOfficeDashboard } from './components/dashboards/HeadOfOfficeDashboard';
import { EvaluatorDashboard } from './components/dashboards/EvaluatorDashboard';
import { DeliberationDashboard } from './components/dashboards/DeliberationDashboard';
import { NomineeDashboard } from './components/dashboards/NomineeDashboard';
import { ReportsView } from './components/reports/ReportsView';
import { CertificateTemplateView } from './components/reports/CertificateTemplateView';
import { AuditLogsView } from './components/audit/AuditLogsView';
import { AwardsCatalogView } from './components/awards/AwardsCatalogView';
import { LoginScreen } from './components/auth/LoginScreen';
import { ChangePasswordScreen } from './components/auth/ChangePasswordScreen';
import { NomineeSignupScreen } from './components/auth/NomineeSignupScreen';
import { ToastHost } from './components/common/ToastHost';
import { AppLoader } from './components/common/AppLoader';
import { showToast } from './lib/toast';

const DESKTOP_BREAKPOINT = 1024;
const SIDEBAR_STORAGE_KEY = 'praise-sidebar-open';
const ACTIVE_VIEW_STORAGE_PREFIX = 'praise-active-view';

const ROLE_TABS: Record<UserProfile['role'], ReadonlySet<string>> = {
  ADMINISTRATOR: new Set([
    'dashboard',
    'secretariat-workbench',
    'new-nomination',
    'all-applications',
    'verification',
    'deliberation',
    'awards-management',
    'offices-management',
    'users-management',
    'reports',
    'certificate-template',
    'audit-logs',
  ]),
  SECRETARIAT: new Set([
    'secretariat-workbench',
    'new-nomination',
    'all-applications',
    'verification',
    'deliberation',
    'reports',
    'certificate-template',
    'audit-logs',
  ]),
  HEAD_OF_OFFICE: new Set(['endorsements', 'my-applications', 'new-nomination', 'awards-catalog']),
  EVALUATOR: new Set(['evaluator-queue', 'awards-catalog']),
  NOMINEE: new Set(['my-applications', 'awards-catalog']),
};

function getPublicAuthRoute(): 'login' | 'signup' {
  return typeof window !== 'undefined' && window.location.hash === '#/signup' ? 'signup' : 'login';
}

function defaultTabForRole(user: UserProfile): string {
  switch (user.role) {
    case 'ADMINISTRATOR':
      return 'dashboard';
    case 'SECRETARIAT':
      return 'secretariat-workbench';
    case 'HEAD_OF_OFFICE':
      return 'endorsements';
    case 'EVALUATOR':
      return 'evaluator-queue';
    case 'NOMINEE':
      return 'my-applications';
    default:
      return 'dashboard';
  }
}

function activeViewStorageKey(userId: string): string {
  return `${ACTIVE_VIEW_STORAGE_PREFIX}:${userId}`;
}

function getRestoredTab(user: UserProfile): string {
  if (typeof window === 'undefined') {
    return defaultTabForRole(user);
  }

  const savedTab = window.localStorage.getItem(activeViewStorageKey(user.id));
  if (user.role === 'NOMINEE' && savedTab === 'new-nomination') {
    return 'my-applications';
  }
  return savedTab && ROLE_TABS[user.role].has(savedTab)
    ? savedTab
    : defaultTabForRole(user);
}

export default function App() {
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(null);
  const [applications, setApplications] = useState<Application[]>([]);
  const [awards, setAwards] = useState<Award[]>([]);
  const [offices, setOffices] = useState<Office[]>([]);
  const [notifications, setNotifications] = useState<InAppNotification[]>([]);
  const [auditLogs, setAuditLogs] = useState<ApplicationHistory[]>([]);
  const [certificateTemplateSettings, setCertificateTemplateSettings] = useState<CertificateTemplateSettings>(DEFAULT_CERTIFICATE_TEMPLATE_SETTINGS);
  const [currentTab, setCurrentTab] = useState<string>('dashboard');
  const [notificationViewerId, setNotificationViewerId] = useState<string>();
  const [nominationNotificationId, setNominationNotificationId] = useState<string>();
  const [openNominationFormRequested, setOpenNominationFormRequested] = useState(false);
  const [isDesktopViewport, setIsDesktopViewport] = useState(() => (
    typeof window === 'undefined' ? true : window.innerWidth >= DESKTOP_BREAKPOINT
  ));
  const [isDesktopSidebarOpen, setIsDesktopSidebarOpen] = useState(() => {
    if (typeof window === 'undefined') {
      return true;
    }

    const savedPreference = window.localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (savedPreference === null) {
      return window.innerWidth >= DESKTOP_BREAKPOINT;
    }

    return savedPreference === 'true';
  });
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isInitializing, setIsInitializing] = useState(true);
  const [loginError, setLoginError] = useState('');
  const [publicAuthRoute, setPublicAuthRoute] = useState<'login' | 'signup'>(getPublicAuthRoute);

  const isSidebarOpen = isDesktopViewport ? isDesktopSidebarOpen : isMobileSidebarOpen;

  const applyStateFromService = useCallback((user: UserProfile | null, preserveTab: boolean) => {
    const nextCertificateTemplateSettings = praiseService.getCertificateTemplateSettings();
    setUsers(praiseService.getUsers());
    setApplications(praiseService.getApplications());
    setAwards(praiseService.getAwards());
    setOffices(praiseService.getOffices());
    setAuditLogs(praiseService.getAllAuditLogs());
    setNotifications(praiseService.getNotifications());
    setCertificateTemplateSettings(nextCertificateTemplateSettings);
    pdfGenerator.setCertificateTemplateSettings(nextCertificateTemplateSettings);
    setCurrentUser(user);
    if (user) {
      setCurrentTab(tab => preserveTab && ROLE_TABS[user.role].has(tab) ? tab : getRestoredTab(user));
    }
  }, []);

  const bootstrapSession = useCallback(async (preserveTab = false) => {
    const snapshot = await praiseService.bootstrap();
    if (!snapshot) {
      setUsers([]);
      setApplications([]);
      setAwards([]);
      setOffices([]);
      setNotifications([]);
      setAuditLogs([]);
      setCertificateTemplateSettings(DEFAULT_CERTIFICATE_TEMPLATE_SETTINGS);
      pdfGenerator.setCertificateTemplateSettings(DEFAULT_CERTIFICATE_TEMPLATE_SETTINGS);
      setCurrentUser(null);
      if (!preserveTab) {
        setCurrentTab('dashboard');
      }
      return;
    }

    applyStateFromService(snapshot.currentUser, preserveTab);
  }, [applyStateFromService]);

  const refreshData = useCallback(async () => {
    if (!currentUser) {
      return;
    }
    await bootstrapSession(true);
  }, [bootstrapSession, currentUser]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const handleResize = () => {
      setIsDesktopViewport(window.innerWidth >= DESKTOP_BREAKPOINT);
    };

    handleResize();
    window.addEventListener('resize', handleResize);

    return () => {
      window.removeEventListener('resize', handleResize);
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(isDesktopSidebarOpen));
  }, [isDesktopSidebarOpen]);

  useEffect(() => {
    if (!currentUser || typeof window === 'undefined' || !ROLE_TABS[currentUser.role].has(currentTab)) {
      return;
    }

    window.localStorage.setItem(activeViewStorageKey(currentUser.id), currentTab);
  }, [currentTab, currentUser]);

  useEffect(() => {
    let cancelled = false;

    const initialize = async () => {
      setIsLoading(true);
      setLoginError('');
      try {
        if (!cancelled) {
          await bootstrapSession(false);
        }
      } catch (error) {
        if (!cancelled) {
          setLoginError(error instanceof Error ? error.message : 'Failed to initialize the application.');
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
          setIsInitializing(false);
        }
      }
    };

    void initialize();

    return () => {
      cancelled = true;
    };
  }, [bootstrapSession]);

  useEffect(() => {
    const handleHashChange = () => setPublicAuthRoute(getPublicAuthRoute());
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  const navigatePublicAuthRoute = useCallback((route: 'login' | 'signup') => {
    if (route === 'signup') {
      window.location.hash = '/signup';
    } else {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    }
    setLoginError('');
    setPublicAuthRoute(route);
  }, []);

  const handleLogin = useCallback(async (email: string, password: string) => {
    setIsLoading(true);
    setLoginError('');
    try {
      await praiseService.login(email, password);
      showToast('Signed in successfully.');
      await bootstrapSession(false);
    } catch (error) {
      setLoginError(error instanceof Error ? error.message : 'Unable to sign in.');
    } finally {
      setIsLoading(false);
    }
  }, [bootstrapSession]);

  const handleNomineeSignup = useCallback(async (fullName: string, email: string, password: string, officeId: string) => {
    setIsLoading(true);
    setLoginError('');
    try {
      await praiseService.registerNominee(fullName, email, password, officeId);
      showToast('Nominee account created successfully.');
      await bootstrapSession(false);
      navigatePublicAuthRoute('login');
    } catch (error) {
      setLoginError(error instanceof Error ? error.message : 'Unable to create the nominee account.');
      throw error;
    } finally {
      setIsLoading(false);
    }
  }, [bootstrapSession, navigatePublicAuthRoute]);

  const handleLogout = useCallback(async () => {
    setIsLoading(true);
    try {
      await praiseService.logout();
      showToast('Signed out successfully.');
      setUsers([]);
      setApplications([]);
      setAwards([]);
      setOffices([]);
      setNotifications([]);
      setAuditLogs([]);
      setCertificateTemplateSettings(DEFAULT_CERTIFICATE_TEMPLATE_SETTINGS);
      pdfGenerator.setCertificateTemplateSettings(DEFAULT_CERTIFICATE_TEMPLATE_SETTINGS);
      if (currentUser && typeof window !== 'undefined') {
        window.localStorage.removeItem(activeViewStorageKey(currentUser.id));
      }
      setCurrentUser(null);
      setCurrentTab('dashboard');
      setIsMobileSidebarOpen(false);
    } finally {
      setIsLoading(false);
    }
  }, [currentUser]);

  const handleChangePassword = useCallback(async (currentPassword: string, newPassword: string) => {
    await praiseService.changePassword(currentPassword, newPassword);
    await bootstrapSession(false);
    showToast('Password changed successfully.');
  }, [bootstrapSession]);

  const handleMarkNotificationRead = useCallback(async (notificationId: string) => {
    await praiseService.markNotificationRead(notificationId);
    setNotifications(praiseService.getNotifications());
  }, []);

  const handleMarkAllNotificationsRead = useCallback(async () => {
    await praiseService.markAllNotificationsRead();
    setNotifications(praiseService.getNotifications());
  }, []);

  const handleSaveCertificateTemplate = useCallback(async (
    settings: Omit<CertificateTemplateSettings, 'updated_at'>
  ) => {
    const updatedSettings = await praiseService.updateCertificateTemplateSettings(settings);
    showToast('Certificate template settings saved.');
    setCertificateTemplateSettings(updatedSettings);
    pdfGenerator.setCertificateTemplateSettings(updatedSettings);
  }, []);

  const handleToggleSidebar = useCallback(() => {
    if (isDesktopViewport) {
      setIsDesktopSidebarOpen(previous => !previous);
      return;
    }

    setIsMobileSidebarOpen(previous => !previous);
  }, [isDesktopViewport]);

  const handleCloseSidebar = useCallback(() => {
    if (!isDesktopViewport) {
      setIsMobileSidebarOpen(false);
    }
  }, [isDesktopViewport]);

  const openingWorkspace = useRef(false);
  const openWorkspace = async (tab: string, options: { applicationId?: string; newForm?: boolean } = {}) => {
    if (!currentUser || openingWorkspace.current) return;
    const roles = currentUser.roles ?? [currentUser.role];
    // Some destinations are shared. Prefer the role that provides the complete view.
    const preferred = tab === 'my-applications' ? 'NOMINEE'
      : tab === 'secretariat-workbench' ? 'SECRETARIAT'
      : roles.includes('ADMINISTRATOR') && ROLE_TABS.ADMINISTRATOR.has(tab) ? 'ADMINISTRATOR'
      : currentUser.role;
    const role = [preferred, currentUser.role, ...roles].find(candidate =>
      roles.includes(candidate) && ROLE_TABS[candidate].has(tab));
    if (!role) {
      showToast('This workspace is unavailable for your assigned roles.', 'error');
      return;
    }
    if (role !== currentUser.role) {
      openingWorkspace.current = true;
      setIsLoading(true);
      try {
        await praiseService.switchRole(role);
        const snapshot = await praiseService.bootstrap();
        if (!snapshot || snapshot.currentUser.role !== role) {
          window.location.reload();
          return;
        }
        applyStateFromService(snapshot.currentUser, true);
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Unable to open this workspace.', 'error');
        // Reload session state if a role changed before the data refresh failed.
        await bootstrapSession().catch(() => window.location.reload());
        return;
      } finally {
        openingWorkspace.current = false;
        setIsLoading(false);
      }
    }
    const nomination = tab === 'my-applications' || tab === 'new-nomination';
    setOpenNominationFormRequested(Boolean(options.newForm));
    setNominationNotificationId(nomination ? options.applicationId : undefined);
    setNotificationViewerId(!nomination && ['all-applications', 'verification', 'endorsements'].includes(tab) ? options.applicationId : undefined);
    setCurrentTab(tab);
  };

  const openSubmission = (applicationId?: string) => {
    if (!currentUser) return;
    const roles = currentUser.roles ?? [currentUser.role];
    const tab = roles.includes('NOMINEE') ? 'my-applications' : 'new-nomination';
    void openWorkspace(tab, { applicationId, newForm: !applicationId });
  };

  const handleOpenNominationForm = () => openSubmission();

  const pendingEndorsementCount = applications.filter(application => {
    const isSameOffice = Boolean(currentUser && hasAssignedOffice(currentUser, application.office_id));
    return (application.status === 'Submitted' || application.status === 'For Endorsement') && isSameOffice;
  }).length;

  const pendingVerificationCount = applications.filter(application =>
    application.status === 'For Verification' || application.status === 'Endorsed' || application.status === 'Submitted'
  ).length;

  const pendingEvaluationCount = applications.filter(application => {
    const isAssigned = currentUser ? isAssignedEvaluator(application, currentUser.id) : false;
    return Boolean(isAssigned)
      && application.processing_stage === 'Evaluation'
      && (application.status === 'For Evaluation' || application.status === 'Under Evaluation');
  }).length;

  const forDeliberationCount = applications.filter(application =>
    application.status === 'For Deliberation' || application.status === 'Evaluation Completed' || application.status === 'Approved'
  ).length;

  const myApplicationsCount = applications.filter(application =>
    currentUser
    && application.status !== 'Draft'
    && (application.nominee_id === currentUser.id || application.nominator_id === currentUser.id)
  ).length;

  if (isInitializing) {
    return <AppLoader />;
  }

  if (!currentUser) {
    if (publicAuthRoute === 'signup') {
      return (
        <>
          <NomineeSignupScreen
            errorMessage={loginError}
            isSubmitting={isLoading}
            onSignup={handleNomineeSignup}
            onNavigateToLogin={() => navigatePublicAuthRoute('login')}
          />
          {isLoading && <AppLoader overlay message="Creating your account..." />}
        </>
      );
    }

    return (
      <>
        <LoginScreen
          errorMessage={loginError}
          isSubmitting={isLoading}
          onLogin={handleLogin}
          onNavigateToSignup={() => navigatePublicAuthRoute('signup')}
        />
        {isLoading && <AppLoader overlay message="Signing you in..." />}
      </>
    );
  }

  if (currentUser.must_change_password) {
    return <>
      <ChangePasswordScreen onChangePassword={handleChangePassword} onLogout={handleLogout} />
      {isLoading && <AppLoader overlay message="Updating your session..." />}
    </>;
  }

  return (
    <div id="praise-app-root" className="min-h-dvh bg-slate-50 text-slate-900 flex font-sans">
      <ToastHost />
      <Sidebar
        currentTab={currentTab}
        onSelectTab={tab => void openWorkspace(tab)}
        userRole={currentUser.role}
        currentUser={currentUser}
        counts={{
          pendingEndorsement: pendingEndorsementCount,
          pendingVerification: pendingVerificationCount,
          pendingEvaluation: pendingEvaluationCount,
          forDeliberation: forDeliberationCount,
          myApplications: myApplicationsCount,
        }}
        isOpen={isSidebarOpen}
        onClose={handleCloseSidebar}
      />

      <div className={`flex-1 flex flex-col min-w-0 transition-[padding] duration-300 ${
        isDesktopSidebarOpen ? 'lg:pl-64' : 'lg:pl-0'
      }`}>
        <Header
          currentUser={currentUser}
          currentTab={currentTab}
          notifications={notifications}
          onMarkNotificationRead={handleMarkNotificationRead}
          onMarkAllNotificationsRead={handleMarkAllNotificationsRead}
          onToggleSidebar={handleToggleSidebar}
          isSidebarOpen={isSidebarOpen}
          onNavigateToTab={(tab, applicationId) => {
            if (tab === 'new-nomination' || (applicationId && tab === 'my-applications')) {
              openSubmission(applicationId);
              return;
            }
            void openWorkspace(tab, { applicationId });
          }}
          onLogout={handleLogout}
        />

        {notificationViewerId && <NominationFormViewerModal applicationId={notificationViewerId} userRole={currentUser.role} onClose={() => setNotificationViewerId(undefined)} />}
        <main className="min-w-0 flex-1 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:p-6 lg:p-8 max-w-7xl w-full mx-auto wrap-anywhere">
          {(currentTab === 'dashboard' || currentTab === 'all-applications' || currentTab === 'awards-management' || currentTab === 'offices-management' || currentTab === 'users-management') && (
            <AdminDashboard
              applications={applications}
              awards={awards}
              offices={offices}
              users={users}
              currentUser={currentUser}
              initialSubTab={
                currentTab === 'awards-management'
                  ? 'awards'
                  : currentTab === 'offices-management'
                    ? 'offices'
                    : currentTab === 'users-management'
                      ? 'users'
                      : 'overview'
              }
              onRefreshData={refreshData}
              onNavigateToNomination={handleOpenNominationForm}
              onSelectAdminSection={section => {
                const sectionTabs = {
                  overview: 'dashboard',
                  awards: 'awards-management',
                  offices: 'offices-management',
                  users: 'users-management',
                } as const;
                setCurrentTab(sectionTabs[section]);
              }}
            />
          )}

          {(currentTab === 'secretariat-workbench' || currentTab === 'verification') && (
            <SecretariatDashboard
              applications={applications}
              evaluators={users.filter(user => (user.roles ?? [user.role]).includes('EVALUATOR') && user.is_active !== false)}
              awards={awards}
              currentUser={currentUser}
              onRefreshData={refreshData}
            />
          )}

          {currentTab === 'endorsements' && (
            <HeadOfOfficeDashboard
              applications={applications}
              currentUser={currentUser}
              awards={awards}
              onRefreshData={refreshData}
              onNavigateToNomination={handleOpenNominationForm}
            />
          )}

          {currentTab === 'evaluator-queue' && (
            <EvaluatorDashboard
              applications={applications}
              awards={awards}
              currentUser={currentUser}
              onRefreshData={refreshData}
            />
          )}

          {currentTab === 'deliberation' && (
            <DeliberationDashboard
              applications={applications}
              users={users}
              awards={awards}
              currentUser={currentUser}
              onRefreshData={refreshData}
            />
          )}

          {currentTab === 'my-applications' && currentUser.role !== 'NOMINEE' && (
            <NomineeDashboard
              applications={applications}
              awards={awards}
              currentUser={currentUser}
              onRefreshData={refreshData}
              onNavigateToNomination={handleOpenNominationForm}
              onNavigateToCorrections={application => {
                setNominationNotificationId(application.id);
                setCurrentTab('new-nomination');
              }}
            />
          )}

          {(currentTab === 'new-nomination' || (currentTab === 'my-applications' && currentUser.role === 'NOMINEE')) && (
            <SubmitNominationView
              applications={applications}
              awards={awards}
              offices={offices}
              currentUser={currentUser}
              onRefreshData={refreshData}
              notificationApplicationId={nominationNotificationId}
              onNotificationHandled={() => setNominationNotificationId(undefined)}
              openFormRequested={openNominationFormRequested}
              onOpenFormRequestHandled={() => setOpenNominationFormRequested(false)}
            />
          )}

          {currentTab === 'awards-catalog' && (
            <AwardsCatalogView
              awards={awards}
              onSelectAwardForNomination={handleOpenNominationForm}
            />
          )}

          {currentTab === 'reports' && (
            <ReportsView
              applications={applications}
              awards={awards}
              offices={offices}
              onNavigateToCertificateTemplate={() => setCurrentTab('certificate-template')}
            />
          )}

          {currentTab === 'certificate-template' && (
            <CertificateTemplateView
              applications={applications}
              awards={awards}
              certificateTemplateSettings={certificateTemplateSettings}
              onSaveCertificateTemplate={handleSaveCertificateTemplate}
              onNavigateBack={() => setCurrentTab('reports')}
            />
          )}

          {currentTab === 'audit-logs' && (
            <AuditLogsView logs={auditLogs} />
          )}
        </main>
      </div>

      {isLoading && <AppLoader overlay message="Updating your session..." />}
    </div>
  );
}
