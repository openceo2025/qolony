// 使う DB（.db ファイル）を選ぶ・新しく作る。運用 DB と同じフォルダーの .db だけを並べる。
// 切り替えは全員に効くので、Top Manager のパスワードが設定されていれば聞く。
import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { DatabaseList } from "../types";

/** 切り替えたら、利用者の選択（DB ごとに ID が違う）を消して読み直す。 */
export function reloadForDatabase() {
  try {
    localStorage.removeItem("qolony.selected_user_id");
    localStorage.removeItem("qolony.selected_user_name");
    localStorage.removeItem("qolony.board.user_id");
  } catch {
    /* 消せなくても読み直せば使える */
  }
  window.location.reload();
}

const sizeLabel = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(bytes / 1024))}KB`;

export function DatabasePanel({ onClose }: { onClose: () => void }) {
  const [list, setList] = useState<DatabaseList | null>(null);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api.databases().then(setList, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  useEffect(() => {
    const close = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await action();
      reloadForDatabase();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <div className="db-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <section className="db-panel" role="dialog" aria-modal="true" aria-labelledby="db-title">
        <header>
          <h2 id="db-title">使う DB</h2>
          <button type="button" className="db-x" aria-label="閉じる" onClick={onClose}>
            ✕
          </button>
        </header>
        {list ? (
          <>
            <p className="db-folder" title={list.Folder}>
              {list.Folder}
            </p>
            <ul className="db-list">
              {list.Items.map((item) => (
                <li key={item.Name} className={item.IsCurrent ? "current" : ""}>
                  <span className="db-name">
                    <b>{item.Name}</b>
                    {item.IsPrimary && <em>運用DB</em>}
                    {item.IsCurrent && <em className="now">使用中</em>}
                    <small>
                      {item.UpdatedAt.replace("T", " ").slice(0, 16)} · {sizeLabel(item.SizeBytes)}
                    </small>
                  </span>
                  <button
                    type="button"
                    disabled={busy || item.IsCurrent}
                    onClick={() => void run(() => api.useDatabase(item.Name, password))}
                  >
                    使う
                  </button>
                </li>
              ))}
            </ul>
            <form
              className="db-new"
              onSubmit={(e) => {
                e.preventDefault();
                void run(() => api.createDatabase(name, password));
              }}
            >
              <label htmlFor="db-new-name">新しい DB</label>
              <div>
                <input
                  id="db-new-name"
                  value={name}
                  placeholder="例: 練習用"
                  maxLength={60}
                  onChange={(e) => setName(e.target.value)}
                />
                <span>.db</span>
                <button type="submit" disabled={busy || !name.trim()}>
                  作って使う
                </button>
              </div>
            </form>
            {list.PasswordRequired && (
              <label className="db-pass">
                Top Manager のパスワード
                <input type="password" value={password} autoComplete="current-password" onChange={(e) => setPassword(e.target.value)} />
              </label>
            )}
            <p className="db-note">運用DB 以外では iQUAVIS との同期とサーバー保存をしません。</p>
          </>
        ) : (
          !error && <p className="db-note">読み込み中…</p>
        )}
        {error && <p className="db-error">{error}</p>}
      </section>
    </div>
  );
}
