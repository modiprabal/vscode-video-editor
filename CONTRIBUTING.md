# Contributing to Quick Video Player & Editor

Thank you for considering contributing to **Quick Video Player & Editor**.

## Development Setup

1. Clone the repository and install dependencies:
   ```bash
   git clone https://github.com/modiprabal/vscode-video-player-editor.git
   cd vscode-video-player-editor
   npm install
   ```
2. Build the extension and webview bundles:
   ```bash
   npm run build
   ```
3. Run the end-to-end media verification tests:
   ```bash
   npm test
   ```
4. Press `F5` in VS Code to launch an Extension Development Host, or package and install locally:
   ```bash
   npm run package
   code --install-extension quick-video-editor-*.vsix --force
   ```

## Pull Request Guidelines

- Branch off `main` using a descriptive branch name (`fix/...`, `feat/...`, or `chore/...`).
- Keep PRs focused and include steps to verify your change.
- Make sure `npm run build` and `npm test` pass before requesting review.
- Reference related issues using `Closes #<issue-number>` in your PR description.
