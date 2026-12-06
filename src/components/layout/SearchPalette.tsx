import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Search } from "lucide-react";
import { useStorageStore } from "../../stores/storageStore";
import { useSensorsList, useStaticSystemInfo } from "../../stores/telemetryStore";
import { routes, useUiStore, type Route } from "../../stores/uiStore";
import { routeKeys } from "./NavigationRail";

interface SearchResult {
  key: string;
  label: string;
  group: string;
  route: Route;
  sensor?: { id: string; name: string };
  drive?: string;
}

const sections: SearchResult[] = routeKeys.map((route) => ({ key: route, label: routes[route], group: "View", route }));

export function useSearchShortcut() {
  useEffect(() => {
    const open = (event: globalThis.KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        useUiStore.getState().setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", open);
    return () => window.removeEventListener("keydown", open);
  }, []);
}

export function SearchPalette() {
  const searchOpen = useUiStore((state) => state.searchOpen);
  return searchOpen ? <SearchDialog /> : null;
}

function SearchDialog() {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const activeOption = useRef<HTMLLIElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const sensors = useSensorsList();
  const system = useStaticSystemInfo();
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (text: string) => {
    const lower = text.toLowerCase();
    return tokens.every((token) => lower.includes(token));
  };
  const results = sections.filter((result) => matches(result.label));
  for (const drive of system?.drives ?? []) {
    if (matches(`${drive.mountPoint} ${drive.model} ${drive.fileSystem}`)) {
      results.push({ key: drive.id, label: `${drive.mountPoint} · ${drive.model}`, group: "Drive", route: "storage", drive: drive.mountPoint });
    }
  }
  if (tokens.length) {
    for (const sensor of sensors) {
      if (results.length >= 30) break;
      if (matches(`${sensor.name} ${sensor.hardwareGroup} ${sensor.hardwareName} ${sensor.sensorType} ${sensor.id}`)) {
        results.push({ key: sensor.id, label: `${sensor.hardwareName} · ${sensor.name}`,
          group: sensor.hardwareGroup, route: "sensors", sensor });
      }
    }
  }
  const activeIndex = Math.min(active, results.length - 1);
  const activeKey = results[activeIndex]?.key;

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const previouslyFocused = document.activeElement;
    element.showModal();
    input.current?.focus();
    return () => {
      element.close();
      if (previouslyFocused instanceof HTMLElement && previouslyFocused.isConnected) previouslyFocused.focus();
    };
  }, []);

  useEffect(() => {
    activeOption.current?.scrollIntoView({ block: "nearest" });
  }, [activeKey]);

  const close = () => useUiStore.getState().setSearchOpen(false);
  const select = (result: SearchResult) => {
    const { openSensor, setRoute } = useUiStore.getState();
    if (result.sensor) openSensor(result.sensor.id, result.sensor.name);
    else {
      if (result.drive) useStorageStore.getState().selectDrive(result.drive);
      setRoute(result.route);
    }
  };
  const handleKeys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (results.length) {
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActive((activeIndex + step + results.length) % results.length);
      }
    } else if (event.key === "Enter" && results[activeIndex]) {
      event.preventDefault();
      select(results[activeIndex]);
    }
  };

  return (
    <dialog ref={dialog} className="modal" aria-label="Search hardware metrics" onCancel={(event) => {
      event.preventDefault();
      close();
    }} onClick={(event) => {
      if (event.target !== event.currentTarget) return;
      const { top, right, bottom, left } = event.currentTarget.getBoundingClientRect();
      if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) close();
    }}>
      <div className="modal-input-wrap">
        <Search size={15} strokeWidth={1.75} aria-hidden="true" />
        <input ref={input} className="modal-input" role="combobox" aria-label="Search views, sensors, or drives"
          aria-expanded="true" aria-controls="palette-results" aria-autocomplete="list"
          aria-activedescendant={activeIndex < 0 ? undefined : `palette-result-${activeIndex}`}
          placeholder="Jump to sensor, drive, or section..." autoComplete="off" value={query} onKeyDown={handleKeys}
          onChange={(event) => { setQuery(event.target.value); setActive(0); }} />
      </div>
      <ul className="modal-list" id="palette-results" role="listbox" aria-label="Search results" hidden={!results.length}>
        {results.map((result, index) => (
          <li key={result.key} id={`palette-result-${index}`} className="modal-item" role="option"
            aria-selected={index === activeIndex} ref={index === activeIndex ? activeOption : undefined}
            onMouseDown={(event) => event.preventDefault()} onClick={() => select(result)}>
            <span>{result.label}</span><span>{result.group}</span>
          </li>
        ))}
      </ul>
      {!results.length && <p className="modal-empty" role="status">No matching views, sensors, or drives.</p>}
    </dialog>
  );
}
