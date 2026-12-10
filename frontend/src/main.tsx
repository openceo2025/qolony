import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@ag-grid-community/styles/ag-grid.css";
import "@ag-grid-community/styles/ag-theme-quartz.css";
import App from "./App";
import { useUiStore } from "./store/uiStore";
import "./styles.css";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // 読み直すのはデータが変わったと知らされたときだけ（lib/changeFeed.ts）。時間がたっただけでは読み直さない。
      staleTime: Infinity,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

// 開いたままアプリを更新すると、画面が更新で消えた古い部品（assets/...js）を読みに行って開けなくなる。
// そのときは1回だけ読み直して新しい画面にする（読み直しても直らないときに繰り返さないよう1分あける）。
window.addEventListener("vite:preloadError", (event) => {
  const key = "qolony.preload_reload_at";
  const last = Number(window.sessionStorage.getItem(key) ?? 0);
  if (Date.now() - last < 60_000) return;
  window.sessionStorage.setItem(key, String(Date.now()));
  event.preventDefault();
  window.location.reload();
});

if (new URLSearchParams(window.location.search).get("view") === "colony") {
  useUiStore.getState().setCurrentTab("colony");
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </React.StrictMode>
);
