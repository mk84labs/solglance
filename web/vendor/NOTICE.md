# Third-party code in web/vendor/

These files are loaded only when someone presses "Connect with phone (QR)" on the connect page.
They are copied unchanged from the npm packages named below. Nothing here is modified.

## WalletConnect Universal Provider

- File: `walletconnect-universal-provider.umd.js` (`dist/index.umd.js`, 468,545 bytes, minified)
- Package: `@walletconnect/universal-provider` 2.26.1
- SHA-256 starts with: `D9BD07B591A00652`
- License: WalletConnect Community License Agreement, 20 August 2025. Full text in `WALLETCONNECT-LICENSE.md`.

**Portions © 2025 Reown, Inc. All Rights Reserved**

Points of that license that matter for this project:

- Free use is limited to 500 monthly active users and 2,500,000 monthly RPC requests; above that a
  commercial license from Reown is required.
- Use must go through Reown's own relay and gateway (the SDK talks to `relay.walletconnect.org`,
  `verify.walletconnect.org`, `pulse.walletconnect.org` and `rpc.walletconnect.org`).
- Changes made to the SDK itself are assigned to Reown, so this file is kept unmodified.
- Reown's names and logos may not be used to endorse SolGlance.

The bundle also carries notices for tslib (Microsoft, 0BSD), noble-hashes and noble-curves
(MIT, Paul Miller) inside the file.

## qrcode-generator

- File: `qrcode-generator.js` (56,694 bytes)
- Package: `qrcode-generator` 1.4.4
- SHA-256 starts with: `18AE399F81182BC9`
- Copyright (c) 2009 Kazuhiko Arase, MIT license (the header inside the file points to it):

  Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
  associated documentation files (the "Software"), to deal in the Software without restriction,
  including without limitation the rights to use, copy, modify, merge, publish, distribute,
  sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
  furnished to do so, subject to the following conditions: The above copyright notice and this
  permission notice shall be included in all copies or substantial portions of the Software.
  THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.

  The word "QR Code" is a registered trademark of DENSO WAVE INCORPORATED.
