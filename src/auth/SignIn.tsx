// Sign-in screen. In mock mode this is a demo account picker with no password; it says so.
// The real sign-in (Clerk, through Madar's backend) replaces the form, not this screen's place.

import { useEffect, useState } from "react";
import { ROLE, useSession, type Role } from "./session";
import { C } from "../ui/theme";

export function BrandMark({ size = 30 }: { size?: number }) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} aria-hidden="true">
      <rect width="32" height="32" rx="7" fill={C.teal} />
      <path d="M6 22c4-1 6-5 10-5s6 3 10 2" fill="none" stroke="#E7EBE4" strokeWidth="2" />
      <path d="M6 15c4-1 6-5 10-5s6 3 10 2" fill="none" stroke="#E7EBE4" strokeWidth="2" opacity=".55" />
      <circle cx="21" cy="19" r="3" fill={C.fire} />
    </svg>
  );
}

const ROLE_HINT: Record<Role, string> = {
  citizen: "ترسل بلاغًا وتتابعه، وترى طريق الابتعاد وأقرب مشفى وملجأ.",
  dispatcher: "تراجع البلاغات، وتشغّل المحاكاة، وترسل الوحدات.",
};

export function SignIn({ wanted }: { wanted: Role }) {
  const { accounts, signIn, signInAs, forget } = useSession();
  const [name, setName] = useState("");
  const [role, setRole] = useState<Role>(wanted);
  const [error, setError] = useState("");

  useEffect(() => { document.title = "تسجيل الدخول — مدينة التدريب الافتراضية"; }, []);
  useEffect(() => setRole(wanted), [wanted]);

  const go = (r: Role) => { if (r !== wanted) location.hash = ROLE[r].home; };

  const submit = () => {
    const n = name.trim();
    if (n.length < 2) { setError("اكتب اسمًا من حرفين على الأقل."); return; }
    if (n.length > 60) { setError("الاسم أطول من ٦٠ حرفًا."); return; }
    setError("");
    go(role); // move first, so the new role never renders on a page it may not open
    signIn(n, role);
  };

  return (
    <main className="signin">
      <div className="signin__card">
        <header className="signin__brand">
          <BrandMark size={36} />
          <div>
            <p className="signin__product">منصة محاكاة الاستجابة للكوارث</p>
            <p className="signin__city">مدينة تدريب افتراضية، ٦ × ٦ كم</p>
          </div>
        </header>

        <h1>تسجيل الدخول</h1>

        {accounts.length > 0 && (
          <section className="signin__known" aria-labelledby="known-h">
            <h2 id="known-h">حسابات على هذا الجهاز</h2>
            <ul>
              {accounts.map((a) => (
                <li key={a.id}>
                  <button type="button" className="signin__account" onClick={() => { go(a.role); signInAs(a.id); }}>
                    <span className="signin__avatar" aria-hidden="true">{a.name.slice(0, 1)}</span>
                    <span><strong>{a.name}</strong><small>{ROLE[a.role].label}</small></span>
                  </button>
                  <button type="button" className="signin__forget" aria-label={`إزالة حساب ${a.name} من هذا الجهاز`} onClick={() => forget(a.id)}>إزالة</button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <form className="signin__form" onSubmit={(e) => { e.preventDefault(); submit(); }} noValidate>
          {accounts.length > 0 && <h2>حساب جديد</h2>}
          <label htmlFor="si-name">الاسم</label>
          <input id="si-name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={60}
            aria-invalid={!!error} aria-describedby={error ? "si-err" : undefined} />

          <fieldset>
            <legend>الدخول بصفة</legend>
            {(Object.keys(ROLE) as Role[]).map((r) => (
              <label key={r} className={`signin__role ${role === r ? "is-on" : ""}`}>
                <input type="radio" name="role" value={r} checked={role === r} onChange={() => setRole(r)} />
                <strong>{ROLE[r].label}</strong>
                <small>{ROLE_HINT[r]}</small>
              </label>
            ))}
          </fieldset>

          {error && <p id="si-err" className="form-error" role="alert">{error}</p>}
          <button type="submit" className="btn btn--primary btn--block">دخول</button>
        </form>

        <p className="signin__note">
          دخول تجريبي بلا كلمة سر، والحسابات محفوظة في هذا المتصفح فقط. عند ربط خادم المشروع يصير الدخول بحساب حقيقي وكلمة سر.
        </p>
      </div>
    </main>
  );
}

/** A citizen opened the operations room. */
export function NotAllowed() {
  const { user, signOut } = useSession();
  useEffect(() => { document.title = "غير مسموح — غرفة العمليات"; }, []);
  return (
    <main className="signin">
      <div className="signin__card">
        <header className="signin__brand"><BrandMark size={36} /><p className="signin__product">غرفة العمليات</p></header>
        <h1>هذه الصفحة لموظفي غرفة العمليات</h1>
        <p>أنت داخل باسم <strong>{user?.name}</strong> بصفة {user && ROLE[user.role].label}.</p>
        <div className="signin__actions">
          <a className="btn btn--primary" href="#/citizen">الذهاب إلى تطبيق المواطن</a>
          <button type="button" className="btn btn--ghost" onClick={signOut}>الدخول بحساب آخر</button>
        </div>
      </div>
    </main>
  );
}

export function UserMenu() {
  const { user, signOut } = useSession();
  if (!user) return null;
  return (
    <div className="usermenu">
      <span className="signin__avatar" aria-hidden="true">{user.name.slice(0, 1)}</span>
      <span className="usermenu__who"><strong>{user.name}</strong><small>{ROLE[user.role].label}</small></span>
      <button type="button" className="btn btn--ghost btn--small" onClick={signOut}>خروج</button>
    </div>
  );
}
