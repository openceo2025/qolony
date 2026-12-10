import { useEffect, useRef, useState } from "react";
import { CHANGES_STREAM_URL, api } from "../api/client";
import { changedTopics, databaseChanged, type FeedSnapshot, type Topic } from "./changeFeed";

export interface ChangeFeedHandlers {
  /** 変わった種類（サーバーが起動し直したときは全部）。初めのつなぎでは呼ばない。 */
  onTopics: (topics: Topic[]) => void;
  /** 使っている DB が変わった（別の PC で切り替えた）。 */
  onDatabase: (name: string) => void;
}

// 流れが切れてから、サーバーが止まったか確かめるまでの待ち。寿命で切れたつなぎ直しなら、この間に hello が届く。
const DOWN_CHECK_MS = 5000;
// サーバーは何も無くても 25 秒ごとに ping を送る。これより長く何も届かなければ、線だけ死んでいる
// （スリープ明け・無線の切り替え・途中の中継だけが切れた）とみなして、つなぎ直す。
const SILENCE_MS = 70_000;

/**
 * 変更の知らせの流れを1本だけ開き、変わった種類を知らせる。サーバーが止まったかどうかも返す。
 *
 * - 画面が隠れている間（別のタブ・最小化）は閉じる。ブラウザが1つのサーバーへ同時に張れる線は6本までで、
 *   開いたままのタブが線を使い切ると、ほかの読み込みが待たされる。戻ったらつなぎ直し、hello の番号で
 *   隠れていた間の変更をまとめて読み直す。
 * - 以前の 10 秒ごとのヘルス確認はやめた。流れが切れて、しばらくつながらないときだけ確かめる。
 */
export function useChangeFeed(handlers: ChangeFeedHandlers): { serverDown: boolean } {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const [serverDown, setServerDown] = useState(false);

  useEffect(() => {
    if (typeof EventSource === "undefined") return undefined;
    let source: EventSource | null = null;
    let known: FeedSnapshot | null = null;
    let stopped = false;
    let retryTimer: number | null = null;
    let downTimer: number | null = null;
    let silenceTimer: number | null = null;
    let retryDelay = 2000;

    const clearTimer = (timer: number | null) => {
      if (timer !== null) window.clearTimeout(timer);
      return null;
    };

    const checkDownLater = () => {
      if (downTimer !== null) return;
      downTimer = window.setTimeout(() => {
        downTimer = null;
        void api.health().then(
          () => setServerDown(false),
          () => setServerDown(true)
        );
      }, DOWN_CHECK_MS);
    };

    const close = () => {
      silenceTimer = clearTimer(silenceTimer);
      source?.close();
      source = null;
    };

    const reconnectLater = () => {
      if (retryTimer !== null) return;
      // 何百台が一度につなぎ直さないよう、ばらす。続けて失敗したら間をあける（最大30秒）。
      const delay = retryDelay + Math.random() * 2000;
      retryDelay = Math.min(retryDelay * 2, 30_000);
      retryTimer = window.setTimeout(() => {
        retryTimer = null;
        open();
      }, delay);
    };

    const heard = () => {
      silenceTimer = clearTimer(silenceTimer);
      silenceTimer = window.setTimeout(() => {
        silenceTimer = null;
        close();
        checkDownLater();
        reconnectLater();
      }, SILENCE_MS);
    };

    const receive = (event: Event) => {
      let next: FeedSnapshot;
      try {
        next = JSON.parse((event as MessageEvent<string>).data) as FeedSnapshot;
      } catch {
        return;
      }
      heard();
      downTimer = clearTimer(downTimer);
      setServerDown(false);
      retryDelay = 2000;
      if (databaseChanged(known, next)) {
        handlersRef.current.onDatabase(next.db);
        return;
      }
      const topics = changedTopics(known, next);
      known = next;
      if (topics.length > 0) handlersRef.current.onTopics(topics);
    };

    function open() {
      if (stopped || source || document.visibilityState !== "visible") return;
      const current = new EventSource(CHANGES_STREAM_URL);
      source = current;
      heard();
      current.addEventListener("hello", receive);
      current.addEventListener("change", receive);
      current.addEventListener("ping", heard);
      current.onerror = () => {
        checkDownLater();
        if (current.readyState === EventSource.CLOSED && source === current) {
          // ブラウザが自分ではつなぎ直さないとき（途中の中継が 502 を返した等）。待ってからつなぎ直す。
          close();
          reconnectLater();
        }
      };
    }

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        open();
      } else {
        downTimer = clearTimer(downTimer);
        close();
      }
    };

    open();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", onVisibility);
      retryTimer = clearTimer(retryTimer);
      downTimer = clearTimer(downTimer);
      close();
    };
  }, []);

  return { serverDown };
}
