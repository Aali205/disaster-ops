import { useEffect, useState } from "react";
import { loadCity } from "./data/city";
import { useStore } from "./store/store";
import { OpsRoom } from "./ops/OpsRoom";
import { CitizenApp } from "./citizen/CitizenApp";

function useRoute() {
  const read = () => (location.hash.startsWith("#/citizen") ? "citizen" : "ops");
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => setRoute(read());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return route;
}

export default function App() {
  const city = useStore((s) => s.city);
  const [error, setError] = useState("");
  const route = useRoute();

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
  return route === "citizen" ? <CitizenApp city={city} /> : <OpsRoom city={city} />;
}
