// Who is signed in. Roles follow Madar's backend memberships (citizen / dispatcher / admin);
// this frontend uses citizen and dispatcher.
//
// Mock mode: a demo sign-in with no password. Accounts are remembered in this browser
// (localStorage) so a citizen keeps the same id and sees their own reports again. The
// signed-in account is kept per tab (sessionStorage), so one tab can be the operations room
// and another a citizen, as in the demo.
//
// http mode (Madar's backend): replace signIn/signOut with Clerk (@clerk/react, as in
// Madar's response-app) and read the role from GET /api/contexts. Screens only use
// `user`, `signIn*` and `signOut`, so they do not change.

import { create } from "zustand";

export type Role = "citizen" | "dispatcher";

export interface Account {
  id: string;
  name: string;
  role: Role;
  createdAt: string;
}

export const ROLE: Record<Role, { label: string; home: string }> = {
  citizen: { label: "مواطن", home: "#/citizen" },
  dispatcher: { label: "موظف غرفة العمليات", home: "#/ops" },
};

const ACCOUNTS_KEY = "disaster-ops/accounts";
const SESSION_KEY = "disaster-ops/session";

const readAccounts = (): Account[] => {
  try { return JSON.parse(localStorage.getItem(ACCOUNTS_KEY) || "[]"); } catch { return []; }
};

interface SessionState {
  accounts: Account[];
  user: Account | null;
  signIn: (name: string, role: Role) => Account;
  signInAs: (id: string) => void;
  signOut: () => void;
  forget: (id: string) => void;
}

export const useSession = create<SessionState>((set, get) => {
  const accounts = readAccounts();
  const current = sessionStorage.getItem(SESSION_KEY);
  const save = (list: Account[]) => localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(list));
  const enter = (a: Account) => { sessionStorage.setItem(SESSION_KEY, a.id); set({ user: a }); };

  return {
    accounts,
    user: accounts.find((a) => a.id === current) ?? null,
    signIn: (name, role) => {
      const clean = name.trim().replace(/\s+/g, " ");
      // the same name and role is the same demo account
      const found = get().accounts.find((a) => a.name === clean && a.role === role);
      const a = found ?? { id: `usr-${crypto.randomUUID().slice(0, 8)}`, name: clean, role, createdAt: new Date().toISOString() };
      if (!found) { const list = [a, ...get().accounts]; save(list); set({ accounts: list }); }
      enter(a);
      return a;
    },
    signInAs: (id) => { const a = get().accounts.find((x) => x.id === id); if (a) enter(a); },
    signOut: () => { sessionStorage.removeItem(SESSION_KEY); set({ user: null }); },
    forget: (id) => {
      const list = get().accounts.filter((a) => a.id !== id);
      save(list);
      set({ accounts: list });
    },
  };
});

// another tab added or removed an account
window.addEventListener("storage", (e) => {
  if (e.key === ACCOUNTS_KEY) useSession.setState({ accounts: readAccounts() });
});
