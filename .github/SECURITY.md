# Security policy

## Supported versions

Only the version running at https://ochovision.pages.dev is supported. Its number is in the page footer. Fixes go into the next release; older versions are not patched.

## Reporting a vulnerability

Do not put the details of a vulnerability in a public issue or pull request.

1. Open the repository's **Security** tab and choose **Report a vulnerability**. Only the maintainer sees the report.
2. If that button is missing, open an issue that says only that you have a security report. The maintainer will arrange a private way to send it.

Include the affected page, file or version, the steps to reproduce it, and what an attacker could do with it.

This is a hobby project with one maintainer, so there is no guaranteed response time and no bounty. Please allow time for a fix before publishing.

## Scope

In scope: the page and its scripts (`public/`), the data pipeline (`pipeline/`), the container and web server configuration, and the GitHub workflows.

Out of scope:

- Faults in YouTube, Reddit, VK, the Internet Archive or other video sites. Report those to the site concerned.
- Videos that are unsuitable or wrongly rated. Open a normal issue.
- Load testing or denial of service against the live site. Please do not do this.

Known risks that have been accepted are listed in [docs/SECURITY-REVIEW.md](../docs/SECURITY-REVIEW.md).
