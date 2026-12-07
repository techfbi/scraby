# Security policy

scraby downloads content from servers you do not control, so security bugs matter here. Thank you for helping keep it safe.

## Reporting a vulnerability

Please **do not open a public issue** for security problems.

Report it privately through GitHub instead: open the **Security** tab of this repository and choose **Report a vulnerability**. Include:

- what an attacker can do, and under which options (for example `--render auto` or a proxy list)
- the smallest page, server response or command that shows it
- the scraby version (`scraby --version`) and Node.js version

You should get a reply within 7 days. Once a fix is released, you will be credited in the release notes unless you prefer not to be.

## Supported versions

Only the latest published version receives security fixes.

## What counts as a vulnerability

Examples of issues we want to hear about:

- reaching localhost, private networks or cloud metadata addresses without `--allow-private-network`
- writing files outside the output folder
- a page that crashes the crawl, hangs it, or makes it use unbounded memory or CPU
- requests that bypass robots.txt or the crawl scope
- proxy credentials appearing in output, logs or error messages
- a rendered page making requests that do not go through the guarded fetcher

The protections scraby already has are listed in the [Security section of the README](README.md#security).
