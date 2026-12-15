# wizz-aycf-route-finder

This project is an expansion of **[AYCF Route Finder (wizz-aycf-route-finder)](https://github.com/alexteodor33/wizz-aycf-route-finder)** by [Alexandru Teodor](https://github.com/alexteodor33).

A lightweight (<1MB) Chrome extension to find available routes on Wizz AYCF (All-You-Can-Fly), expanded with additional search and routing capabilities:
- **Configurable Request Delay:** Adjustable delay (in ms) with random jitter to prevent automated rate-limiting flags.
- **Arrival Airport Search:** Search for all available inbound flights arriving at a specific airport.
- **Multi-Day Search:** Check route availability across multiple selected dates in a single run.
- **Smart A → B Routing:** Automatically checks direct flights and calculates chronologically valid 1-stop layovers with customizable maximum layover durations.

**DISCLAIMER: This extension is not affiliated with Wizz Air or its partners in any way. It is a personal project to help Multipass users find available routes.**

Please use responsibly and at your own risk. Doing too many searches in a short period of time will result in temporary rate limiting.

No data is collected.

## Installation

1. Download or clone this repository.
2. Open Google Chrome and navigate to `chrome://extensions/`.
3. Enable **Developer mode** by toggling the switch in the top right corner.
4. Click on the **Load unpacked** button in the top left corner.
5. Select the directory containing the extension files.

The extension should now be installed and visible in your Chrome browser. Click on the extension icon and make sure it's pinned.

## Credits & License

Original project created by [Alexandru Teodor](https://github.com/alexteodor33) - [Original Repository](https://github.com/alexteodor33/wizz-aycf-route-finder) | [Chrome Web Store](https://chromewebstore.google.com/detail/aycf-route-finder/ppopfobaaakhcogialemngniimoplcnp).

MIT License, see [LICENSE](LICENSE) file.