import { useEffect, useState } from "react";
import { loadCity } from "./data/city";
import { useStore } from "./store/store";
import { OpsRoom } from "./ops/OpsRoom";
import { CitizenApp } from "./citizen/CitizenApp";
import { useSession } from "./auth/session";
import { NotAllowed, SignIn } from "./auth/SignIn";

function useRoute() {
  const read = () => (location.hash.startsWith("#/citizen") ? "citizen" : "ops");
  // read at render time: sign-in changes the hash and the user in one go, and the
  // hashchange event would arrive one render late
  const [, rerender] = useState(0);
  useEffect(() => {
    const on = () => rerender((n) => n + 1);
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return read();
}

export default function App() {
  const city = useStore((s) => s.city);
  const [error, setError] = useState("");
  const route = useRoute();
  const user = useSession((s) => s.user);

  useEffect(() => {
    loadCity()
      .then((c) => {
        useStore.getState().setCity(c);
        const s = useStore.getState();
        const inc = s.incidents.find((i) => i.id === s.activeIncidentId);
        if (inc?.scenarioId) void s.startRun(inc.id, inc.scenarioId);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  if (error) return <div className="boot" role="alert"><p>{error}</p><button type="button" className="btn" onClick={() => location.reload()}>إعادة المحاولة</button></div>;
  if (!city) return <div className="boot" aria-busy="true"><p>جارٍ تحميل خريطة المدينة الافتراضية</p></div>;
  if (!user) return <SignIn wanted={route === "citizen" ? "citizen" : "dispatcher"} />;
  if (route === "citizen") return <CitizenApp city={city} />;
  return user.role === "dispatcher" ? <OpsRoom city={city} /> : <NotAllowed />;
}
