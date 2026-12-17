# ほかのプロジェクト管理ツールと、同じタスクを両側から編集する

QOLONY 単体で使う場合は設定不要。外部への自動接続・全件転送・依存パッケージ追加はない。必要な既存タスクだけを、名前ではなく両側の ID で結び付ける。

| 連携 | 実際にやり取りする範囲 | 動き方 |
|---|---|---|
| iQUAVIS | 既存のブックで扱う名称・日程・メモ等。進捗・親の集計・未計測値には従来の個別ルールがある | 通常運用は Excel マクロブックを中継。「Excelへの書き出し」と「iQUAVISサーバーへの保存成功」は別。 |
| Microsoft Planner | タスク名、詳細の説明テキスト | Graph v1.0。タスク本体と詳細それぞれの ETag を使用する。 |
| Azure Boards | 作業項目のタイトル | REST 7.1。版番号を同じ JSON Patch 内で検査する。HTML の説明やカスタムフィールドは変更しない。 |
| OpenProject | ワークパッケージの件名、説明の原文（Markdown/プレーン） | API v3。更新前の lockVersion を送る。表示用HTMLやプロジェクトの他項目は書き換えない。 |

下3つはファイルの疑似連携ではなく HTTP API。既存タスク同士の連携であり、タスク新規作成、削除の伝播、担当者や権限付与、履歴・添付・依存関係の複製はしない。QOLONY 独自の機能はそのまま残る。期限・ステータスの意味を混同しないため、新アダプターはそれらを同期しない。

## 最初の1件を安全に試す

1. この変更を含む QOLONY サーバーを通常どおり起動。テスト用環境なら、その環境の**運用DB**に架空のタスクを1件用意する。稼働中の会社の DB や契約テナントで初めて試さない。アプリ内の「試しのDB」は外部連携を拒否する。
2. [設定例](companion-sync.example.json) を **Git の外**の自分だけが読めるフォルダーへコピーする。例から不要な接続・ペアを消し、使う1件だけ残す。自分の QOLONY 利用者 ID（担当者本人または Top Manager）、タスク ID、実際の DB ファイル名、対応先タスク ID とプラン／プロジェクトを入れる。QOLONY の ID は起動したサーバーの `/api/meta` の users、`/api/tasks` の Id、DB 名は `/api/health` の database で確認できる。Azure はプロジェクト名、OpenProject は数値プロジェクト ID。
3. 外部サービスで**許可を受けた**資格を用意し、自分のプロセスの環境変数へ渡す。JSON に書くのは値ではなく `QOLONY_SYNC_` から始まる**変数名**。Planner は Graph 向け Microsoft Entra アクセストークン（組織の委任例 `Tasks.ReadWrite`）、Azure は **Azure DevOps** 向けアクセストークン（作業項目を編集できる権限）、OpenProject は API トークン。Graph と Azure のトークンは流用しない。アクセストークン取得・更新や組織による同意をアプリが代行することはない。更新時の通知や監査履歴は外部サービスの通常設定に従う。設定先は管理者が確認した HTTPS に限る（ループバック QOLONY のみ HTTP 可）。ログやコミットに資格を載せない。
4. QOLONY の **backend フォルダー**から実行する。Python は通常の QOLONY 環境を使う。Windows の展開版は、変更を含む版をビルドした後に `python` の代わりに `..\runtime\python.exe` を使える。以下の相対パスは自分の私有フォルダーに置き換える。

```sh
python -m app.companions.cli ../../qolony-private/sync.json design-review --state ../../qolony-private/pairs.sqlite
```

既定は**両端の読み取りだけ**で、状態ファイルも新規作成しない。各項目の共通基準・現在値・予定方向を確認する。`pull` は外部→QOLONY、`push` は QOLONY→外部。初回で値が違うときも、勝手にどちらかを正としない。たとえば名称だけ QOLONY を採用したいときは、同じコマンドに `--choose name=qolony` を付けて再度プレビュー。説明は `memo=external` など。競合項目以外には指定できない。

```sh
# 表示された全64桁の ticket に置き換える。--choose はプレビューと同じ指定にする。
python -m app.companions.cli ../../qolony-private/sync.json design-review --state ../../qolony-private/pairs.sqlite --choose name=qolony --apply SHA256
```

初回に値が一致していれば `--choose` 不要。`--apply` でも両端を再取得。プレビュー後の変更を検出したら書かない。状態は両側の値を再確認した後でのみ保存する。基準値・プレビューには仕事の名称や本文が入るため、状態ファイルや出力も社内文書として扱う。

## 編集しながら使う

初回確認済みのペアは、毎回の方向指定なしで使える。QOLONY の画面を使い続けたまま、外部側でも編集してよい。

```sh
# 一度だけ。何も変わっていなければ外部へ書かない。
python -m app.companions.cli ../../qolony-private/sync.json design-review --state ../../qolony-private/pairs.sqlite --sync-once

# 独立したCLIプロセスで60秒おきに同期。Ctrl+Cで終了。サーバーやブラウザーにポーリングを追加しない。
python -m app.companions.cli ../../qolony-private/sync.json design-review --state ../../qolony-private/pairs.sqlite --watch 60
```

例：QOLONY で名称、Planner で説明を変えると、両方が両側へ届く。両側で同じ項目を別々に変えた場合は、その項目に触らず監視を止める。別項目の安全な変更は反映できる。プレビューから値を見て、どちらか選ぶか、両方の内容を自分でまとめてから再開する。対象が消えた場合は反対側を消さない。名前で別タスクを自動的に結び直すこともない。

終了コードは 0（正常）、2（競合を保留）、1（認証、対象違い、版違い、通信などのエラー）。401 は資格を更新、403 は権限を確認、429 は時間をおく。途中で失敗しても一部の書き込みは既に相手へ届いている場合がある。書き込みをそのまま再送せず、必ず両端を新しく読み直す。複数サービスをまたぐ分散トランザクションやミリ秒単位のリアルタイム同期ではない。

## iQUAVIS 運用で変わる点

既存の同期・除外・競合解消画面、Windows Excel／VBAによるサーバー保存は残している。通常同期にも重複 ID の事前検査を追加した。Excel が読込中に変わったり、スナップショット取得後に別の操作でブックが保存されたことを検出した場合は、古い行の値や作業中のブックで上書きしない。ブックを再読込し、人が Excel を保存している最中に同時に上書きしないこと。外部 Excel と QOLONY DB を単一のトランザクションとしてロックするものではない。表示対象の ID 重複を直してから通常同期を再開する。

iQUAVIS の接続方式は既存の環境設定・契約で決まる。新しい3アダプター向けの環境変数やアクセストークンを iQUAVIS に入れる必要はない。

## 確認に使った仕様

- [電通総研 iQUAVIS ツールチェーン事例](https://mfg.dentsusoken.com/product/iquavis/toolchain.php)。製品には API 連携事例があるが、会社の契約でこの API が使えることを保証するものではない。
- Microsoft Graph: [Planner タスクの更新](https://learn.microsoft.com/en-us/graph/api/plannertask-update?view=graph-rest-1.0)、[タスク詳細の更新](https://learn.microsoft.com/en-us/graph/api/plannertaskdetails-update?view=graph-rest-1.0)。
- Microsoft: [Azure DevOps Work Items – Update 7.1](https://learn.microsoft.com/en-us/rest/api/azure/devops/wit/work-items/update?view=azure-devops-rest-7.1)、[Microsoft Entra OAuth](https://learn.microsoft.com/en-us/azure/devops/integrate/get-started/authentication/entra-oauth?view=azure-devops)。
- OpenProject: [Work packages](https://www.openproject.org/docs/api/endpoints/work-packages/)、[API 認証](https://www.openproject.org/docs/api/introduction/)。

## 検証範囲

使い捨ての SQLite、QOLONY の HTTP エンドポイント、合成したブック、外部 HTTP のテストダブルで検証。会社のデータ、実 iQUAVIS／Excel セッション、Microsoft／OpenProject 実テナントでは検証していない。初回の実接続には組織が許可したテスト環境を使う。
