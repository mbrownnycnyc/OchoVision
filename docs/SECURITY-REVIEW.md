# Security review, 27 December 2026

Scope: the web page, the pipeline, the container and the CI files, against the OWASP Top 10 (2021 categories).
Method: reading the code, plus Semgrep, Gitleaks, Trivy, zizmor and an OWASP ZAP baseline scan of the running container.

| Category | Finding | Result |
|---|---|---|
| A01 Access control | IDs from other sites became cache file names without a check, so `../` could have left the cache folder | Fixed: `valid()` in `pipeline/common.py`, with tests |
| A02 Cryptography | SHA-1 names cache files. It protects nothing | Accepted, marked in the code |
| A03 Injection | Titles are inserted as text. No `innerHTML`, `eval` or shell commands built from input | No change needed |
| A04 Design | The parental PIN is stored in the browser and can be read or cleared there | Accepted: documented as a speed bump |
| A05 Misconfiguration | No Content Security Policy or framing protection | Fixed in `public/_headers` and `deploy/nginx.conf` |
| A05 Misconfiguration | The policy let the page embed any HTTPS site | Fixed: `build.py` lists only the sites in the guide, and a test checks it |
| A05 Misconfiguration | The container ran as root with a writable file system | Fixed: unprivileged user; Compose adds read-only files and no capabilities |
| A06 Components | The nginx base image had known critical and high vulnerabilities | Fixed: current image, plus Alpine updates at build time |
| A07 Authentication | No accounts or sessions | Not applicable |
| A08 Integrity | Release tools and images were not pinned to versions | Fixed: pinned; Dependabot proposes updates |
| A09 Logging | Static site with no server code | Not applicable |
| A10 Request forgery | `urlopen` also accepts `file://` | Fixed: `open_https()` refuses anything but HTTPS |

## Accepted risks

- Some allowed frames are small independent PeerTube hosts. Those frames are sandboxed and cannot navigate the page.
- YouTube's player script runs in the page. YouTube changes it without notice, so its content cannot be pinned.
- YouTube's own frame is not sandboxed, because its script creates it.
- `hls.js` is a vendored copy (1.6.13), which Dependabot does not track. Check its releases by hand.
  Use the full build: the "light" one cannot play separate sound tracks, which is how Reddit stores sound.
- Embedded sites receive the viewer's IP address when a video plays, as with any embed.

ZAP rules that do not apply are listed with reasons in `.github/zap.conf`.
