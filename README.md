# vscode-retex

[retex](https://gitlab.com/severin-lemaignan/retex)（LuaLaTeX 互換の TeX エンジン）を VS Code で使うための拡張機能です。

- retex が無ければ自動でインストールします（Windows / WSL・Linux / macOS）。
- retex の新しいバージョンが出たら、更新するか聞きます。公開から3日以上たったものだけが対象です。
- 更新で困ったら「retex: 前のバージョンに戻す」で戻せます。
- `retex lsp` を言語サーバーとして起動します。保存するとビルドされ、エラー・補完・ホバー・定義ジャンプが使えます。
- PDF の表示と SyncTeX は [LaTeX Workshop](https://marketplace.visualstudio.com/items?itemName=James-Yu.latex-workshop) を使います（一緒に入ります）。ビルド・補完・ホバーは retex の言語サーバーが行うので、LaTeX Workshop の自動ビルド、補完、参照・引用・コマンドのホバーは既定でオフにしています。数式のホバープレビューは LaTeX Workshop のものを使います。
- LaTeX Workshop のビルドボタン（緑の ▶）も retex でビルドします。保存時に自動でビルドされるので、普段は押す必要はありません。
- 整形（フォーマット）はまだありません。retex に整形機能が入ったら対応する予定です。

## インストール

1. [vscode-retex.vsix](https://github.com/cotrin8672/vscode-retex/releases/latest/download/vscode-retex.vsix)（常に最新版）をダウンロードします。
2. VS Code の拡張機能ビューの「…」メニューから「VSIX からのインストール...」を選び、ダウンロードしたファイルを指定します。WSL で使う場合は、WSL のフォルダを開いた状態で入れてください。
3. `.tex` ファイルを開くと、retex のインストールが始まります。

この拡張機能自体の新しいバージョンも、GitHub Releases に出ると更新するか聞きます。

## 設定

| 設定 | 既定値 | 内容 |
|---|---|---|
| `retex.updates` | `ask` | `never` にすると更新を確認しません。提出前など、今の環境を変えたくないときに。 |
| `retex.minReleaseAgeDays` | `3` | 公開からこの日数がたったリリースだけを更新の対象にします。 |
| `retex.checkIntervalDays` | `1` | 更新を確認する間隔（日）。 |
| `retex.path` | 空 | 自分で入れた retex を使う場合のパス。指定するとインストールと更新はしません。 |

ステータスバーの `retex x.y.z` をクリックすると、更新の確認・元に戻す・言語サーバーの再起動ができます。

## 開発

```sh
npm install
npm test          # ロジックのテスト
npm run package   # vscode-retex.vsix を作る
```

リリースは `package.json` の `version` を上げて `npm run package` し、`gh release create vX.Y.Z vscode-retex.vsix` で作ります。
ファイル名を `vscode-retex.vsix` に固定しているので、上のリンクが常に最新版を指します。
