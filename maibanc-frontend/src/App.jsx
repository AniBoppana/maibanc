import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { SignedIn, SignedOut, SignIn, UserButton, useAuth } from '@clerk/clerk-react';
import Dashboard from './components/Dashboard';
import NetWorth from './components/NetWorth';
import Transactions from './components/Transactions';
import Budgets from './components/Budgets';
import Investments from './components/Investments';
import Bills from './components/Bills';
import Reconcile from './components/Reconcile';
import Debts from './components/Debts';
import Forecast from './components/Forecast';
import TaxReport from './components/TaxReport';
import BusinessPnL from './components/BusinessPnL';
import Reports from './components/Reports';
import Insights from './components/Insights';
import ConnectBank from './components/ConnectBank';
import SidebarAccounts from './components/SidebarAccounts';
import Workspace from './components/Workspace';
import Contacts from './components/Contacts';
import Invoices from './components/Invoices';
import Mileage from './components/Mileage';
import MoneyOwed from './components/MoneyOwed';
import ScheduleC from './components/ScheduleC';
import Statements from './components/Statements';
import InviteBanner from './components/InviteBanner';
import api, { describeError, setClerkTokenGetter } from './api';
import { getWorkspaceId, ROLE_LABELS, setWorkspaceId, useWorkspace, WorkspaceContext } from './workspace';
import {
  IconGrid,
  IconTrendUp,
  IconList,
  IconTarget,
  IconBarChart,
  IconCalendar,
  IconFile,
  IconClipboard,
  IconBriefcase,
  IconSpark,
  IconBank,
  IconPeople,
  IconReceipt,
  IconCheck,
  IconTrendDown,
  IconContact,
  IconRoute,
  IconScale,
  IconStatement,
  IconForm,
  IconInvoice,
  IconMenu,
} from './Icons';
import './App.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Default staleTime is 0, so every remount/tab-focus refetched from
      // the network even for data that just loaded — costly when each
      // round trip has to reach a cold-started backend/database. Cached
      // data is shown instantly and refreshed in the background instead.
      staleTime: 60 * 1000,
      refetchOnWindowFocus: false,
    },
  },
});

const PAGES = [
  { id: 'dashboard', label: 'Dashboard', icon: IconGrid, component: Dashboard },
  { id: 'transactions', label: 'Transactions', icon: IconList, component: Transactions },
  { id: 'reconcile', label: 'Reconcile', icon: IconCheck, component: Reconcile },
  { id: 'bills', label: 'Bills', icon: IconReceipt, component: Bills },
  { id: 'investments', label: 'Investments', icon: IconBarChart, component: Investments },
  { id: 'forecast', label: 'Calendar & Forecast', icon: IconCalendar, component: Forecast },
  { id: 'budgets', label: 'Budgets', icon: IconTarget, component: Budgets },
  { id: 'debts', label: 'Loans & Debt', icon: IconTrendDown, component: Debts },
  { id: 'networth', label: 'Net Worth', icon: IconTrendUp, component: NetWorth },
  { id: 'reports', label: 'Reports', icon: IconClipboard, component: Reports },
  { id: 'tax', label: 'Tax Report', icon: IconFile, component: TaxReport },
  { id: 'business', label: 'Business P&L', icon: IconBriefcase, component: BusinessPnL },
  { id: 'insights', label: 'Insights', icon: IconSpark, component: Insights },
  // Only where business tools are on (Workspace page).
  { id: 'invoices', label: 'Invoices & Estimates', icon: IconInvoice, component: Invoices, business: true },
  { id: 'owed', label: 'Money Owed', icon: IconScale, component: MoneyOwed, business: true },
  { id: 'mileage', label: 'Mileage', icon: IconRoute, component: Mileage, business: true },
  { id: 'statements', label: 'Statements', icon: IconStatement, component: Statements, business: true },
  { id: 'schedule-c', label: 'Schedule C', icon: IconForm, component: ScheduleC, business: true },
  { id: 'contacts', label: 'Clients & Vendors', icon: IconContact, component: Contacts, business: true },
  { id: 'connect', label: 'Connect Bank', icon: IconBank, component: ConnectBank },
  { id: 'workspace', label: 'Workspace', icon: IconPeople, component: Workspace },
];

// Lets any page (e.g. clicking a day on the calendar) switch tabs and hand
// the destination page a bit of state — no router in this app, so this is
// the one shared way to navigate-with-data instead of just navigate.
const NavigationContext = createContext((_pageId, _params) => {});
export function useNavigate() {
  return useContext(NavigationContext);
}

const CLERK_APPEARANCE = {
  variables: {
    colorPrimary: '#00bf63',
    colorText: '#23262b',
    colorTextSecondary: '#7c8289',
    colorBackground: '#ffffff',
    borderRadius: '11px',
    fontFamily: 'Public Sans, -apple-system, sans-serif',
  },
};

// Registers Clerk's token getter with the shared axios instance so every
// existing api.get/post call across every page picks up real auth with no
// per-component changes.
function AuthBridge() {
  const { getToken } = useAuth();
  useEffect(() => {
    setClerkTokenGetter(getToken);
    return () => setClerkTokenGetter(null);
  }, [getToken]);
  return null;
}

// Loads the signed-in user's workspaces and keeps track of the one in view.
// Switching throws away everything loaded so far: none of it belongs to the other one.
function WorkspaceProvider({ children }) {
  const [selectedId, setSelectedId] = useState(getWorkspaceId);
  const { data: workspaces, error } = useQuery({
    queryKey: ['workspaces'],
    queryFn: async () => (await api.get('/api/workspaces')).data.workspaces,
  });
  const switchTo = useCallback((id) => {
    setWorkspaceId(id);
    setSelectedId(id);
    queryClient.clear();
  }, []);

  // The remembered workspace may belong to someone else who used this browser, or access may have ended.
  const current = workspaces?.find((w) => w.id === selectedId) ?? workspaces?.[0] ?? null;
  const stale = Boolean(current && selectedId && current.id !== selectedId);
  useEffect(() => {
    if (stale) switchTo(current.id);
  }, [stale, current, switchTo]);

  const value = useMemo(
    () => ({
      workspaces: workspaces ?? [],
      current,
      canEdit: current?.role === 'owner' || current?.role === 'bookkeeper',
      isOwner: current?.role === 'owner',
      switchTo,
    }),
    [workspaces, current, switchTo]
  );

  if (!current || stale) {
    return (
      <div className="mc-shell p-10 font-body text-sm text-charcoal-soft">
        {error ? describeError(error, 'Maibanc could not be opened.') : 'Loading…'}
      </div>
    );
  }
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

function WorkspaceSwitcher() {
  const { workspaces, current, switchTo } = useWorkspace();
  if (workspaces.length < 2) return null;
  return (
    <div className="mb-4 px-2">
      <select
        value={current.id}
        onChange={(e) => switchTo(e.target.value)}
        aria-label="Workspace"
        className="mc-select w-full font-semibold"
      >
        {workspaces.map((w) => (
          <option key={w.id} value={w.id}>
            {w.name}
          </option>
        ))}
      </select>
      {current.role !== 'owner' && (
        <span className="mc-chip mt-2 bg-blue-soft text-blue">{ROLE_LABELS[current.role]}</span>
      )}
    </div>
  );
}

function NavItem({ page, active, onSelect }) {
  const Icon = page.icon;
  return (
    <button data-active={active} aria-current={active ? 'page' : undefined} onClick={() => onSelect(page.id)} className="mc-nav-item">
      <Icon className="h-[18px] w-[18px] shrink-0" />
      {page.label}
    </button>
  );
}

function AppShell() {
  const { current } = useWorkspace();
  const pages = PAGES.filter((p) => !p.business || current.businessTools);
  // Plaid OAuth institutions (Fidelity, etc.) navigate the whole tab away
  // and back to this URL with ?oauth_state_id=... — land on Connect Bank so
  // ConnectBank's resume logic actually mounts and runs. Otherwise the
  // current tab is kept in the URL hash so a reload doesn't bounce back to
  // the dashboard.
  const [currentPage, setCurrentPageState] = useState(() => {
    if (window.location.search.includes('oauth_state_id')) return 'connect';
    return window.location.hash.slice(1);
  });
  const active = pages.find((p) => p.id === currentPage) ?? pages[0];
  const ActivePage = active.component;
  const [pageParams, setPageParams] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false); // small screens only

  const navigate = (id, params = null) => {
    setPageParams(params);
    setCurrentPageState(id);
    setMenuOpen(false);
    window.history.replaceState(null, '', `#${id}`);
    window.scrollTo({ top: 0 });
  };
  const navItem = (page) => <NavItem key={page.id} page={page} active={page === active} onSelect={navigate} />;
  const business = pages.filter((p) => p.business);

  return (
    <div className="mc-shell md:flex">
      <header className="mc-topbar sticky top-0 z-30 flex items-center justify-between px-4 py-3 md:hidden">
        <img src="/logo.svg" alt="Maibanc" className="h-6 w-auto" />
        <button
          onClick={() => setMenuOpen((open) => !open)}
          aria-expanded={menuOpen}
          aria-controls="sidebar"
          className="mc-btn-secondary flex items-center gap-2"
        >
          <IconMenu className="h-4 w-4" />
          {menuOpen ? 'Close' : 'Menu'}
        </button>
      </header>
      <aside
        id="sidebar"
        className={`mc-sidebar w-full shrink-0 flex-col overflow-y-auto px-3 py-5 md:flex md:w-60 ${menuOpen ? 'flex' : 'hidden'}`}
      >
        <div className="mb-5 flex items-center justify-between px-2">
          <img src="/logo.svg" alt="Maibanc" className="hidden h-7 w-auto md:block" />
          <UserButton appearance={CLERK_APPEARANCE} />
        </div>
        <WorkspaceSwitcher />
        <nav className="flex flex-col gap-0.5">
          {pages.filter((p) => !p.business).map(navItem)}
          {business.length > 0 && (
            <>
              <div className="mt-4 px-3 pb-1 font-body text-[12px] font-semibold uppercase tracking-wide text-charcoal-soft">
                Running a Business
              </div>
              {business.map(navItem)}
            </>
          )}
        </nav>
        <SidebarAccounts />
      </aside>

      <main className={`min-w-0 flex-1 ${menuOpen ? 'hidden md:block' : ''}`}>
        <NavigationContext.Provider value={navigate}>
          <InviteBanner />
          <ActivePage key={`${current.id}:${active.id}`} params={pageParams} />
        </NavigationContext.Provider>
      </main>
    </div>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <SignedOut>
        <div className="mc-shell flex items-center justify-center p-6">
          <div className="w-full max-w-sm">
            <img src="/logo.svg" alt="Maibanc" className="mx-auto mb-8 h-8 w-auto" />
            <SignIn appearance={CLERK_APPEARANCE} />
          </div>
        </div>
      </SignedOut>
      <SignedIn>
        <AuthBridge />
        <WorkspaceProvider>
          <AppShell />
        </WorkspaceProvider>
      </SignedIn>
    </QueryClientProvider>
  );
}

export default App;
