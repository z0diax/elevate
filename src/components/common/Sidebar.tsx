import React, { useEffect, useRef } from 'react';
import { UserProfile, UserRole } from '../../types';
import { APP_LOGO_URL } from '../../lib/branding';
import { 
  LayoutDashboard, 
  FilePlus, 
  FileCheck2, 
  UserCheck, 
  Scale, 
  Sparkles, 
  Award, 
  Building2, 
  Users, 
  FileBarChart, 
  History, 
  Search,
  CheckCircle2,
  FolderOpen,
  X
} from 'lucide-react';

interface SidebarProps {
  currentTab: string;
  onSelectTab: (tab: string) => void;
  userRole: UserRole;
  currentUser?: UserProfile | null;
  counts: {
    pendingEndorsement: number;
    pendingVerification: number;
    pendingEvaluation: number;
    forDeliberation: number;
    myApplications: number;
  };
  isOpen: boolean;
  onClose: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  currentTab,
  onSelectTab,
  userRole,
  currentUser,
  counts,
  isOpen,
  onClose
}) => {
  const sidebarRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!isOpen) return;
    const desktop = window.matchMedia('(min-width: 1024px)');
    const previousFocus = document.activeElement as HTMLElement | null;
    let previousOverflow: string | undefined;
    const restoreScroll = () => {
      if (previousOverflow === undefined) return;
      document.body.style.overflow = previousOverflow;
      previousOverflow = undefined;
    };
    const updateScroll = () => {
      if (desktop.matches) restoreScroll();
      else if (previousOverflow === undefined) {
        previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        sidebarRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
      }
    };
    updateScroll();
    desktop.addEventListener('change', updateScroll);
    const handleKeyDown = (event: KeyboardEvent) => {
      if (desktop.matches) return;
      if (event.key === 'Escape') { event.preventDefault(); onClose(); }
      if (event.key !== 'Tab') return;
      const buttons = Array.from(sidebarRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
      const first = buttons[0];
      const last = buttons[buttons.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      if (previousOverflow !== undefined) previousFocus?.focus();
      restoreScroll();
      desktop.removeEventListener('change', updateScroll);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);
  interface NavItem {
    id: string;
    label: string;
    icon: React.ComponentType<{ size?: number; className?: string }>;
    badge?: number;
    roles: UserRole[];
    section?: string;
  }

  const navItems: NavItem[] = [
    // Primary Dashboards
    {
      id: 'dashboard',
      label: 'Admin Dashboard',
      icon: LayoutDashboard,
      roles: ['ADMINISTRATOR'],
      section: 'Main Menu'
    },
    {
      id: 'secretariat-workbench',
      label: 'Secretariat Desk',
      icon: LayoutDashboard,
      roles: ['SECRETARIAT'],
      section: 'Main Menu'
    },
    {
      id: 'endorsements',
      label: 'Office Endorsements',
      icon: UserCheck,
      badge: counts.pendingEndorsement,
      roles: ['HEAD_OF_OFFICE'],
      section: 'Main Menu'
    },
    {
      id: 'evaluator-queue',
      label: 'Evaluator Matrix',
      icon: Scale,
      badge: counts.pendingEvaluation,
      roles: ['EVALUATOR'],
      section: 'Main Menu'
    },
    {
      id: 'my-applications',
      label: 'My Nominations',
      icon: FolderOpen,
      badge: counts.myApplications,
      roles: ['HEAD_OF_OFFICE', 'NOMINEE'],
      section: 'Main Menu'
    },

    // Workflow Actions
    {
      id: 'new-nomination',
      label: 'Submit Nomination',
      icon: FilePlus,
      roles: ['ADMINISTRATOR', 'SECRETARIAT'],
      section: 'Applications'
    },
    {
      id: 'all-applications',
      label: 'All Applications',
      icon: Search,
      roles: ['ADMINISTRATOR', 'SECRETARIAT'],
      section: 'Applications'
    },
    {
      id: 'verification',
      label: 'Document Verification',
      icon: FileCheck2,
      badge: counts.pendingVerification,
      roles: ['SECRETARIAT', 'ADMINISTRATOR'],
      section: 'Applications'
    },
    {
      id: 'deliberation',
      label: 'PRAISE Deliberation',
      icon: Sparkles,
      badge: counts.forDeliberation,
      roles: ['ADMINISTRATOR', 'SECRETARIAT'],
      section: 'Applications'
    },

    // Configuration & Admin
    {
      id: 'awards-management',
      label: 'Manage Awards',
      icon: Award,
      roles: ['ADMINISTRATOR'],
      section: 'System'
    },
    {
      id: 'offices-management',
      label: 'Offices & Depts',
      icon: Building2,
      roles: ['ADMINISTRATOR'],
      section: 'System'
    },
    {
      id: 'users-management',
      label: 'User Access',
      icon: Users,
      roles: ['ADMINISTRATOR'],
      section: 'System'
    },

    // Public / Reference / Reports
    {
      id: 'awards-catalog',
      label: 'Awards Guidelines',
      icon: Award,
      roles: ['HEAD_OF_OFFICE', 'EVALUATOR', 'NOMINEE'],
      section: 'System'
    },
    {
      id: 'reports',
      label: 'Reports & Certificates',
      icon: FileBarChart,
      roles: ['ADMINISTRATOR', 'SECRETARIAT'],
      section: 'System'
    },
    {
      id: 'audit-logs',
      label: 'Audit Logs',
      icon: History,
      roles: ['ADMINISTRATOR', 'SECRETARIAT'],
      section: 'System'
    }
  ];

  const assignedRoles = currentUser?.roles ?? [userRole];
  const visibleItems = navItems.filter(item => assignedRoles.some(role => item.roles.includes(role)));

  // Group by section preserving specified order
  const sectionOrder = ['Main Menu', 'Applications', 'System'];
  const sections = sectionOrder.filter(sec => visibleItems.some(item => (item.section || 'Main Menu') === sec));

  return (
    <>
      {/* Mobile backdrop */}
      {isOpen && (
        <div
          onClick={onClose}
          className="fixed inset-0 z-40 bg-slate-950/70 backdrop-blur-xs lg:hidden"
        />
      )}

      <aside
        ref={sidebarRef}
        id="app-sidebar"
        inert={!isOpen}
        aria-label="Main navigation"
        className={`fixed inset-y-0 left-0 z-50 w-72 max-w-[calc(100%-2rem)] lg:w-64 bg-slate-900 border-r border-slate-800 text-slate-300 transition-transform duration-300 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] ${
          isOpen ? 'translate-x-0 lg:translate-x-0' : '-translate-x-full lg:-translate-x-full'
        } flex flex-col justify-between`}
      >
        {/* Brand Banner */}
        <div className="p-5 border-b border-slate-800 bg-slate-900/80 flex items-center gap-3">
          <div className="w-10 h-10 flex items-center justify-center shrink-0">
            <img src={APP_LOGO_URL} alt="HRMDO PRAISE logo" className="app-logo-outlined h-full w-full object-contain" />
          </div>
          <div className="min-w-0">
            <h1 className="text-white text-xs font-bold tracking-widest uppercase truncate">HRMDO</h1>
            <p className="text-blue-400 text-[10px] uppercase tracking-tighter font-semibold truncate">PRAISE Management</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close navigation" className="ml-auto shrink-0 rounded-lg p-2 text-slate-300 hover:bg-slate-800 lg:hidden"><X size={20} /></button>
        </div>

        {/* Navigation list */}
        <nav className="min-h-0 flex-1 py-4 px-3 space-y-4 overflow-y-auto overscroll-contain">
          {sections.map(section => {
            const sectionItems = visibleItems.filter(i => (i.section || 'Main Menu') === section);
            if (sectionItems.length === 0) return null;

            return (
              <div key={section} className="space-y-1">
                <div className="text-slate-500 text-[10px] font-bold uppercase tracking-wider px-3 py-1.5">
                  {section}
                </div>
                <div className="space-y-1">
                  {sectionItems.map(item => {
                    const Icon = item.icon;
                    const isActive = currentTab === item.id || (item.id === 'reports' && currentTab === 'certificate-template');

                    return (
                      <button
                        key={item.id}
                        id={`nav-tab-${item.id}`}
                        onClick={() => {
                          onSelectTab(item.id);
                          onClose();
                        }}
                        className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                          isActive
                            ? 'bg-blue-600 text-white font-semibold'
                            : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <Icon size={16} className={isActive ? 'shrink-0 text-white' : 'shrink-0 text-slate-400'} />
                          <span className="safe-long-text text-left">{item.label}</span>
                        </div>
                        {item.roles.includes(userRole) && item.badge !== undefined && item.badge > 0 && (
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                              isActive
                                ? 'bg-white text-blue-700'
                                : 'bg-slate-800 text-blue-400 border border-slate-700'
                            }`}
                          >
                            {item.badge}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </nav>

        {/* Bottom User Card in Sidebar */}
        <div className="p-4 border-t border-slate-800 bg-slate-900/60">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-full bg-slate-700 flex items-center justify-center text-xs text-white font-bold shrink-0">
              {currentUser?.full_name ? currentUser.full_name.charAt(0) : 'U'}
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-xs text-white font-medium truncate">
                {currentUser?.full_name || 'Active User'}
              </p>
              <p className="text-[10px] text-slate-400 truncate">
                {assignedRoles.map(role => role.replace(/_/g, ' ')).join(' ? ')}
              </p>
            </div>
          </div>
        </div>
      </aside>
    </>
  );
};
