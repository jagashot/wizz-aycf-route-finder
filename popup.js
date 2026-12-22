console.log("popup.js loaded");

let searchAbortController = null;
let isSearchStopped = false;

function abortableSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timeoutId = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timeoutId);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true }
    );
  });
}

function setSearchingUI(isSearching) {
  const searchBtn = document.getElementById("search-flights");
  const stopBtn = document.getElementById("stop-search");
  if (searchBtn) searchBtn.disabled = isSearching;
  if (stopBtn) stopBtn.style.display = isSearching ? "inline-flex" : "none";
}

function stopCurrentSearch() {
  isSearchStopped = true;
  if (searchAbortController) {
    searchAbortController.abort();
  }
  stopAudio();
  setSearchingUI(false);
}

function getSearchMode() {
  const selected = document.querySelector('input[name="search-mode"]:checked');
  return selected ? selected.value : "departure";
}

function getSelectedDates() {
  const checkboxes = document.querySelectorAll('input[name="flight-date"]:checked');
  return Array.from(checkboxes).map((cb) => cb.value);
}

function getJitteredDelay() {
  const delayInput = document.getElementById("delay-input");
  const baseDelay = delayInput ? parseInt(delayInput.value, 10) || 3000 : 3000;
  const safeBase = Math.max(500, baseDelay);
  const jitter = safeBase * 0.2;
  return Math.floor(safeBase - jitter + Math.random() * (jitter * 2));
}

function getMaxLayoverHours() {
  const layoverInput = document.getElementById("max-layover-input");
  const hours = layoverInput ? parseInt(layoverInput.value, 10) : 36;
  return Math.max(1, hours || 36);
}

function formatDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function addDaysToDateStr(dateStr, daysToAdd) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const next = new Date(y, m - 1, d + daysToAdd);
  return formatDate(next);
}

function parseClockTime(timeStr) {
  const clean = timeStr.split("(")[0].trim().toLowerCase();
  const isPM = clean.includes("pm");
  const isAM = clean.includes("am");
  const numericPart = clean.replace(/[apm\s]/g, "");
  let [hours, minutes] = numericPart.split(":").map(Number);

  if (isPM && hours < 12) hours += 12;
  if (isAM && hours === 12) hours = 0;

  return { hours: hours || 0, minutes: minutes || 0 };
}

function parseIsoDateOrFallback(rawDate, fallbackDateStr) {
  if (rawDate && /^\d{4}-\d{2}-\d{2}/.test(rawDate.trim())) {
    return rawDate.trim().slice(0, 10).split("-").map(Number);
  }
  if (rawDate) {
    const parsed = new Date(rawDate);
    if (!isNaN(parsed.getTime())) {
      return [parsed.getFullYear(), parsed.getMonth() + 1, parsed.getDate()];
    }
  }
  return fallbackDateStr.split("-").map(Number);
}

// Parse exact departure & arrival Date objects, handling 12h/24h times and overnight flights
function getFlightTimestamps(flight, fallbackDateStr) {
  const { hours: depH, minutes: depM } = parseClockTime(flight.departure);
  const { hours: arrH, minutes: arrM } = parseClockTime(flight.arrival);

  const [y, m, d] = parseIsoDateOrFallback(flight.departureDate, fallbackDateStr);
  const depDateObj = new Date(y, m - 1, d, depH, depM, 0, 0);

  let arrDateObj;
  if (flight.arrivalDate && /^\d{4}-\d{2}-\d{2}/.test(flight.arrivalDate.trim())) {
    const [ay, am, ad] = flight.arrivalDate.trim().slice(0, 10).split("-").map(Number);
    arrDateObj = new Date(ay, am - 1, ad, arrH, arrM, 0, 0);
  } else {
    arrDateObj = new Date(y, m - 1, d, arrH, arrM, 0, 0);
    if (arrDateObj <= depDateObj) {
      arrDateObj.setDate(arrDateObj.getDate() + 1);
    }
  }

  return { depDateObj, arrDateObj };
}

function formatMinutes(totalMinutes) {
  const hours = Math.floor(totalMinutes / 60);
  const mins = Math.round(totalMinutes % 60);
  return `${hours}h ${mins}m`;
}

// Fetch full Wizz Air network route map (cached for 1 hour)
async function fetchAllNetworkRoutes() {
  const pageData = localStorage.getItem("wizz_page_data");
  if (pageData) {
    const data = JSON.parse(pageData);
    const oneHourInMs = 60 * 60 * 1000;
    if (Date.now() - data.timestamp < oneHourInMs && data.routes) {
      console.log("Using cached routes data");
      return data.routes;
    }
  }

  return new Promise((resolve, reject) => {
    chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
      const currentTab = tabs[0];
      if (currentTab && currentTab.url && currentTab.url.includes("multipass.wizzair.com")) {
        chrome.tabs.sendMessage(
          currentTab.id,
          { action: "getDestinations" },
          function (response) {
            if (response && response.routes) {
              const existingData = JSON.parse(localStorage.getItem("wizz_page_data") || "{}");
              existingData.routes = response.routes;
              existingData.timestamp = Date.now();
              localStorage.setItem("wizz_page_data", JSON.stringify(existingData));
              resolve(response.routes);
            } else if (response && response.error) {
              reject(new Error(response.error));
            } else {
              reject(new Error("Failed to fetch routes data"));
            }
          }
        );
      } else {
        chrome.tabs.create({
          url: "https://multipass.wizzair.com/w6/subscriptions/spa/private-page/wallets",
        });
        reject(
          new Error(
            "Not on the Wizzair Multipass page. Opening the correct page for you. Please enter any random route and press Search."
          )
        );
      }
    });
  });
}

function extractConnectedAirports(routes, airportCode, mode) {
  if (mode === "departure") {
    const routeObj = routes.find((route) => route.departureStation.id === airportCode);
    if (routeObj && routeObj.arrivalStations) {
      return routeObj.arrivalStations.map((station) => station.id);
    }
    return null;
  } else {
    const origins = routes
      .filter(
        (route) =>
          route.arrivalStations &&
          route.arrivalStations.some((station) => station.id === airportCode)
      )
      .map((route) => route.departureStation.id);
    return origins.length > 0 ? origins : null;
  }
}

async function getDynamicUrl() {
  const pageData = localStorage.getItem("wizz_page_data");
  if (pageData) {
    const data = JSON.parse(pageData);
    const oneHourInMs = 60 * 60 * 1000;
    if (Date.now() - data.timestamp < oneHourInMs && data.dynamicUrl) {
      return data.dynamicUrl;
    }
  }

  return new Promise((resolve, reject) => {
    chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
      const currentTab = tabs[0];
      chrome.tabs.sendMessage(
        currentTab.id,
        { action: "getDynamicUrl" },
        function (response) {
          if (chrome.runtime.lastError) {
            reject(chrome.runtime.lastError);
          } else if (response && response.dynamicUrl) {
            const pageData = JSON.parse(localStorage.getItem("wizz_page_data") || "{}");
            pageData.dynamicUrl = response.dynamicUrl;
            pageData.timestamp = Date.now();
            localStorage.setItem("wizz_page_data", JSON.stringify(pageData));
            resolve(response.dynamicUrl);
          } else if (response && response.error) {
            reject(new Error(response.error));
          } else {
            reject(new Error("Failed to get dynamic URL"));
          }
        }
      );
    });
  });
}

async function checkRoute(origin, destination, date, signal) {
  try {
    const delay = getJitteredDelay();
    await abortableSleep(delay, signal);

    const dynamicUrl = await getDynamicUrl();
    const pageData = JSON.parse(localStorage.getItem("wizz_page_data") || "{}");

    const data = {
      flightType: "OW",
      origin: origin,
      destination: destination,
      departure: date,
      arrival: "",
      intervalSubtype: null,
    };

    let headers = {
      "Content-Type": "application/json",
    };

    const oneHourInMs = 60 * 60 * 1000;
    if (pageData.headers && Date.now() - pageData.timestamp < oneHourInMs) {
      headers = { ...headers, ...pageData.headers };
    } else {
      const [tab] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      });
      const response = await new Promise((resolve) => {
        chrome.tabs.sendMessage(tab.id, { action: "getHeaders" }, resolve);
      });
      if (response && response.headers) {
        headers = { ...headers, ...response.headers };
      }
    }

    const fetchResponse = await fetch(dynamicUrl, {
      method: "POST",
      headers: headers,
      body: JSON.stringify(data),
      signal: signal,
    });

    if (!fetchResponse.ok) {
      throw new Error(`HTTP error! status: ${fetchResponse.status}`);
    }

    const responseData = await fetchResponse.json();
    return responseData.flightsOutbound || [];
  } catch (error) {
    if (error.name === "AbortError") {
      throw error;
    }
    console.error("Error in checkRoute:", error);
    if (error.message.includes("429")) {
      document.querySelector("#rate-limited-message").style.display = "block";
    }
    throw error;
  }
}

function buildCacheKey(mode, airportA, airportB, date, maxLayoverHours = 36) {
  if (mode === "route") {
    return `ROUTE-${airportA}-${airportB}-${date}-${maxLayoverHours}H`;
  }
  const prefix = mode === "arrival" ? "ARR" : "DEP";
  return `${prefix}-${airportA}-${date}`;
}

function setCachedResults(key, results) {
  const cacheData = {
    results: results,
    timestamp: Date.now(),
  };
  localStorage.setItem(key, JSON.stringify(cacheData));
}

function getCachedResults(key) {
  const cachedData = localStorage.getItem(key);
  if (cachedData) {
    const { results, timestamp } = JSON.parse(cachedData);
    const eightHoursInMs = 8 * 60 * 60 * 1000;
    if (Date.now() - timestamp < eightHoursInMs) {
      return results;
    } else {
      clearCache(key);
    }
  }
  return null;
}

function clearCache(key) {
  localStorage.removeItem(key);
}

function stopAudio() {
  const audioPlayer = document.getElementById("background-music");
  if (audioPlayer) {
    audioPlayer.pause();
    audioPlayer.remove();
  }
}

async function checkAllRoutes() {
  const audioCheckbox = document.getElementById("play-audio-checkbox");
  const audioPlayer = document.getElementById("background-music");
  if (audioCheckbox.checked && audioPlayer) {
    audioPlayer.play();
  }

  const airportInput = document.getElementById("airport-input");
  const destinationInput = document.getElementById("destination-input");
  const targetAirport = airportInput.value.trim().toUpperCase();
  const destAirport = destinationInput.value.trim().toUpperCase();
  const selectedDates = getSelectedDates();
  const mode = getSearchMode();
  const maxLayoverHours = getMaxLayoverHours();

  if (!targetAirport) {
    alert(`Please enter ${mode === "arrival" ? "an arrival" : "a departure"} airport code.`);
    stopAudio();
    return;
  }
  if (mode === "route" && !destAirport) {
    alert("Please enter a destination airport code.");
    stopAudio();
    return;
  }
  if (mode === "route" && targetAirport === destAirport) {
    alert("Departure and destination airports must be different.");
    stopAudio();
    return;
  }
  if (selectedDates.length === 0) {
    alert("Please select at least one date.");
    stopAudio();
    return;
  }

  isSearchStopped = false;
  searchAbortController = new AbortController();
  const { signal } = searchAbortController;
  setSearchingUI(true);

  const routeListElement = document.querySelector(".route-list");
  document.querySelector("#rate-limited-message").style.display = "none";
  routeListElement.innerHTML = "";

  const progressElement = document.createElement("div");
  progressElement.id = "progress";
  progressElement.style.marginBottom = "10px";
  progressElement.style.fontWeight = "600";
  routeListElement.appendChild(progressElement);

  const state = {
    requestsMade: 0,
    isRateLimited: false,
  };

  async function paceRequests() {
    if (state.requestsMade > 0 && state.requestsMade % 25 === 0) {
      progressElement.textContent = "Taking a 15 second break to avoid rate limiting...";
      await abortableSleep(15000, signal);
    }
    state.requestsMade++;
  }

  try {
    const allNetworkRoutes = await fetchAllNetworkRoutes();
    let totalFound = 0;

    if (mode === "route") {
      // SMART A -> B ROUTING
      const directDestinations = extractConnectedAirports(allNetworkRoutes, targetAirport, "departure") || [];
      const hasDirectRoute = directDestinations.includes(destAirport);
      const forceLayovers = document.getElementById("force-layover-checkbox").checked;

      // Find all intermediate hubs X where A -> X and X -> B exist
      const validOriginsForDest = extractConnectedAirports(allNetworkRoutes, destAirport, "arrival") || [];
      const layoverHubs = directDestinations.filter(
        (hub) => validOriginsForDest.includes(hub) && hub !== targetAirport && hub !== destAirport
      );

      if (!hasDirectRoute && layoverHubs.length === 0) {
        progressElement.remove();
        routeListElement.innerHTML = `<p class="is-size-5 has-text-centered">No direct or 1-stop routes exist in Wizz Air's network between ${targetAirport} and ${destAirport}.</p>`;
        return;
      }

      // Compute maximum valid bookable date (today + 3 days for AYCF 72h window)
      const maxSearchDateObj = new Date();
      maxSearchDateObj.setDate(maxSearchDateObj.getDate() + 3);
      const maxBookableDateStr = formatDate(maxSearchDateObj);

      for (const date of selectedDates) {
        if (state.isRateLimited || isSearchStopped) break;

        const currentCacheKey = buildCacheKey("route", targetAirport, destAirport, date, maxLayoverHours);
        const cached = getCachedResults(currentCacheKey);
        if (cached) {
          displayResults({ [date]: cached }, true, currentCacheKey);
          totalFound += cached.length;
          continue;
        }

        const dateResults = [];

        // Step 1: Check Direct Route if available
        if (hasDirectRoute) {
          progressElement.textContent = `[${date}] Checking direct route ${targetAirport} → ${destAirport}...`;
          await paceRequests();
          try {
            const flights = await checkRoute(targetAirport, destAirport, date, signal);
            flights.forEach((flight) => {
              const flightInfo = {
                type: "direct",
                route: `${targetAirport} (${flight.departureStationText}) to ${destAirport} (${flight.arrivalStationText}) - ${flight.flightCode}`,
                date: flight.departureDate || date,
                departure: `${flight.departure} (${flight.departureOffsetText})`,
                arrival: `${flight.arrival} (${flight.arrivalOffsetText})`,
                duration: flight.duration,
              };
              dateResults.push(flightInfo);
              totalFound++;
              displayResults({ [date]: [flightInfo] }, true, currentCacheKey);
            });
          } catch (err) {
            if (err.name === "AbortError") break;
            if (err.message.includes("429")) {
              state.isRateLimited = true;
              break;
            }
          }
        }

        // Step 2: Check 1-stop layovers if no direct route exists OR user forced layover search
        if (!state.isRateLimited && !isSearchStopped && (!hasDirectRoute || forceLayovers)) {
          const leg2Cache = {};
          const daysLookahead = Math.ceil(maxLayoverHours / 24);

          for (let i = 0; i < layoverHubs.length; i++) {
            if (state.isRateLimited || isSearchStopped) break;
            const hub = layoverHubs[i];
            progressElement.textContent = `[${date}] Checking via ${hub} (${i + 1}/${layoverHubs.length} hubs)...`;

            await paceRequests();
            let leg1Flights = [];
            try {
              leg1Flights = await checkRoute(targetAirport, hub, date, signal);
            } catch (err) {
              if (err.name === "AbortError") break;
              if (err.message.includes("429")) {
                state.isRateLimited = true;
                break;
              }
              continue;
            }

            if (!leg1Flights || leg1Flights.length === 0) continue;

            // Determine all candidate dates Leg 2 could depart on within maxLayoverHours
            const candidateLeg2Dates = new Set();
            const parsedLeg1 = leg1Flights.map((f1) => {
              const times = getFlightTimestamps(f1, date);
              const landDateStr = formatDate(times.arrDateObj);

              for (let offset = 0; offset <= daysLookahead; offset++) {
                const candidateDate = addDaysToDateStr(landDateStr, offset);
                if (candidateDate <= maxBookableDateStr) {
                  candidateLeg2Dates.add(candidateDate);
                }
              }
              return { flight: f1, ...times };
            });

            // Fetch Leg 2 flights for needed dates
            const leg2FlightsAll = [];
            for (const l2Date of candidateLeg2Dates) {
              if (state.isRateLimited || isSearchStopped) break;
              const l2Key = `${hub}-${destAirport}-${l2Date}`;
              if (!leg2Cache[l2Key]) {
                progressElement.textContent = `[${date}] Found ${targetAirport}→${hub}, checking ${hub}→${destAirport} on ${l2Date}...`;
                await paceRequests();
                try {
                  const res = await checkRoute(hub, destAirport, l2Date, signal);
                  leg2Cache[l2Key] = res.map((f) => ({ ...f, _queriedDate: l2Date }));
                } catch (err) {
                  if (err.name === "AbortError") break;
                  if (err.message.includes("429")) {
                    state.isRateLimited = true;
                    break;
                  }
                  leg2Cache[l2Key] = [];
                }
              }
              leg2FlightsAll.push(...(leg2Cache[l2Key] || []));
            }

            if (isSearchStopped) break;

            // Chronologically match Leg 1 -> Leg 2 using configured maxLayoverHours
            const MIN_LAYOVER_MINS = 60;
            const MAX_LAYOVER_MINS = maxLayoverHours * 60;

            for (const l1 of parsedLeg1) {
              for (const f2 of leg2FlightsAll) {
                const l2DateUsed = f2._queriedDate || date;
                const l2Times = getFlightTimestamps(f2, l2DateUsed);
                const layoverMins = (l2Times.depDateObj - l1.arrDateObj) / (1000 * 60);

                if (layoverMins >= MIN_LAYOVER_MINS && layoverMins <= MAX_LAYOVER_MINS) {
                  const connectionInfo = {
                    type: "connection",
                    hub: hub,
                    route: `${targetAirport} → ${hub} → ${destAirport} (Layover: ${formatMinutes(layoverMins)})`,
                    date: l1.flight.departureDate || date,
                    departure: `${l1.flight.departure} (${l1.flight.departureOffsetText})`,
                    arrival: `${f2.arrival} (${f2.arrivalOffsetText}) on ${f2.departureDate || l2DateUsed}`,
                    leg1: `${targetAirport} (${l1.flight.departureStationText}) → ${hub} (${l1.flight.arrivalStationText}) | ${l1.flight.flightCode} | Dep ${l1.flight.departure} - Arr ${l1.flight.arrival} (${l1.flight.duration})`,
                    leg2: `${hub} (${f2.departureStationText}) → ${destAirport} (${f2.arrivalStationText}) | ${f2.flightCode} | ${f2.departureDate || l2DateUsed} Dep ${f2.departure} - Arr ${f2.arrival} (${f2.duration})`,
                    layoverDuration: formatMinutes(layoverMins),
                  };
                  dateResults.push(connectionInfo);
                  totalFound++;
                  displayResults({ [date]: [connectionInfo] }, true, currentCacheKey);
                }
              }
            }
          }
        }

        if (!state.isRateLimited && !isSearchStopped && dateResults.length > 0) {
          setCachedResults(currentCacheKey, dateResults);
        }
      }
    } else {
      // STANDARD DEPARTURE OR ARRIVAL SEARCH ACROSS MULTIPLE DAYS
      const connectedAirports = extractConnectedAirports(allNetworkRoutes, targetAirport, mode);
      if (!connectedAirports) {
        const directionText = mode === "departure" ? "from" : "to";
        throw new Error(`No routes found ${directionText} ${targetAirport}`);
      }

      for (const date of selectedDates) {
        if (state.isRateLimited || isSearchStopped) break;

        const currentCacheKey = buildCacheKey(mode, targetAirport, null, date);
        const cached = getCachedResults(currentCacheKey);
        if (cached) {
          displayResults({ [date]: cached }, true, currentCacheKey);
          totalFound += cached.length;
          continue;
        }

        const dateResults = [];

        for (let i = 0; i < connectedAirports.length; i++) {
          if (state.isRateLimited || isSearchStopped) break;
          const otherAirport = connectedAirports[i];
          const origin = mode === "departure" ? targetAirport : otherAirport;
          const destination = mode === "departure" ? otherAirport : targetAirport;

          progressElement.textContent = `[${date}] Checking ${origin} to ${destination}... (${i + 1}/${connectedAirports.length})`;
          await paceRequests();

          try {
            const flights = await checkRoute(origin, destination, date, signal);
            if (flights && flights.length > 0) {
              flights.forEach((flight) => {
                const flightInfo = {
                  type: "direct",
                  route: `${origin} (${flight.departureStationText}) to ${destination} (${flight.arrivalStationText}) - ${flight.flightCode}`,
                  date: flight.departureDate || date,
                  departure: `${flight.departure} (${flight.departureOffsetText})`,
                  arrival: `${flight.arrival} (${flight.arrivalOffsetText})`,
                  duration: flight.duration,
                };
                dateResults.push(flightInfo);
                totalFound++;
                displayResults({ [date]: [flightInfo] }, true, currentCacheKey);
              });
            }
          } catch (error) {
            if (error.name === "AbortError") break;
            if (error.message.includes("429")) {
              state.isRateLimited = true;
              break;
            }
          }
        }

        if (!state.isRateLimited && !isSearchStopped && dateResults.length > 0) {
          setCachedResults(currentCacheKey, dateResults);
        }
      }
    }

    if (isSearchStopped) {
      progressElement.textContent = "Search stopped by user. Showing partial results.";
    } else {
      progressElement.remove();
      if (!state.isRateLimited && totalFound === 0) {
        routeListElement.innerHTML = `<p class="is-size-5 has-text-centered">No flights available for the selected date(s).</p>`;
      }
    }
  } catch (error) {
    if (error.name === "AbortError") {
      progressElement.textContent = "Search stopped by user. Showing partial results.";
    } else {
      console.error("An error occurred:", error.message);
      progressElement.remove();
      routeListElement.innerHTML = `<p>Error: ${error.message}</p>`;
    }
  } finally {
    searchAbortController = null;
    setSearchingUI(false);
    stopAudio();
  }
}

function displayResults(flightsByDate, append = false, currentCacheKey = null) {
  const resultsDiv = document.querySelector(".route-list");
  if (!resultsDiv) return;

  if (!append) {
    resultsDiv.innerHTML = "";
  }

  resultsDiv.style.fontFamily = "Arial, sans-serif";
  resultsDiv.style.maxWidth = "600px";
  resultsDiv.style.margin = "0 auto";

  const mode = getSearchMode();
  const airport = document.getElementById("airport-input").value.trim().toUpperCase();
  const destAirport = document.getElementById("destination-input").value.trim().toUpperCase();
  const maxLayoverHours = getMaxLayoverHours();

  for (const [date, flights] of Object.entries(flightsByDate)) {
    if (flights.length > 0) {
      const resolvedKey =
        currentCacheKey || buildCacheKey(mode, airport, destAirport, date, maxLayoverHours);

      let dateHeader = resultsDiv.querySelector(`h3[data-date="${date}"]`);
      let flightList = resultsDiv.querySelector(`ul[data-date="${date}"]`);

      if (!dateHeader) {
        dateHeader = document.createElement("h3");
        dateHeader.setAttribute("data-date", date);
        dateHeader.style.display = "flex";
        dateHeader.style.justifyContent = "space-between";
        dateHeader.style.alignItems = "center";
        dateHeader.style.backgroundColor = "#f0f0f0";
        dateHeader.style.padding = "10px";
        dateHeader.style.marginTop = "12px";
        dateHeader.style.borderRadius = "5px";

        const dateText = document.createElement("span");
        const [y, m, d] = date.split("-").map(Number);
        dateText.textContent = new Date(y, m - 1, d).toLocaleDateString("en-US", {
          weekday: "long",
          day: "numeric",
          month: "long",
          year: "numeric",
        });
        dateHeader.appendChild(dateText);

        const clearCacheButton = document.createElement("button");
        clearCacheButton.textContent = "♻️ Refresh Cache";
        clearCacheButton.style.padding = "5px 10px";
        clearCacheButton.style.fontSize = "12px";
        clearCacheButton.style.backgroundColor = "#f0f0f0";
        clearCacheButton.style.border = "1px solid #ccc";
        clearCacheButton.style.borderRadius = "3px";
        clearCacheButton.style.cursor = "pointer";
        clearCacheButton.addEventListener("click", () => {
          clearCache(resolvedKey);
          checkAllRoutes();
        });

        dateHeader.appendChild(clearCacheButton);
        resultsDiv.appendChild(dateHeader);
      }

      if (!flightList) {
        flightList = document.createElement("ul");
        flightList.setAttribute("data-date", date);
        flightList.style.listStyleType = "none";
        flightList.style.padding = "0";
        resultsDiv.appendChild(flightList);
      }

      for (const flight of flights) {
        const flightItem = document.createElement("li");
        flightItem.style.marginBottom = "12px";
        flightItem.style.padding = "10px";
        flightItem.style.border = "1px solid #ddd";
        flightItem.style.borderRadius = "5px";
        flightItem.style.display = "flex";
        flightItem.style.flexDirection = "column";
        flightItem.style.gap = "5px";

        if (flight.type === "connection") {
          flightItem.style.borderLeft = "4px solid #485fc7";

          const routeDiv = document.createElement("div");
          routeDiv.textContent = `🔄 ${flight.route}`;
          routeDiv.style.fontWeight = "bold";

          const leg1Div = document.createElement("div");
          leg1Div.textContent = `Leg 1: ${flight.leg1}`;
          leg1Div.style.fontSize = "0.88em";

          const leg2Div = document.createElement("div");
          leg2Div.textContent = `Leg 2: ${flight.leg2}`;
          leg2Div.style.fontSize = "0.88em";

          flightItem.appendChild(routeDiv);
          flightItem.appendChild(leg1Div);
          flightItem.appendChild(leg2Div);
        } else {
          const routeDiv = document.createElement("div");
          routeDiv.textContent = flight.route;
          routeDiv.style.fontWeight = "bold";
          routeDiv.style.marginBottom = "5px";

          const detailsDiv = document.createElement("div");
          detailsDiv.style.display = "flex";
          detailsDiv.style.justifyContent = "space-between";

          const departureDiv = document.createElement("div");
          departureDiv.textContent = `✈️ Departure: ${flight.departure}`;

          const arrivalDiv = document.createElement("div");
          arrivalDiv.textContent = `🛬 Arrival: ${flight.arrival}`;

          const durationDiv = document.createElement("div");
          durationDiv.textContent = `⏱️ Duration: ${flight.duration}`;

          detailsDiv.appendChild(departureDiv);
          detailsDiv.appendChild(arrivalDiv);
          detailsDiv.appendChild(durationDiv);

          flightItem.appendChild(routeDiv);
          flightItem.appendChild(detailsDiv);

          const returnCacheKey = `${resolvedKey}-return-${flight.route}`;
          const cachedReturnData = localStorage.getItem(returnCacheKey);

          if (!cachedReturnData) {
            const findReturnButton = document.createElement("button");
            findReturnButton.textContent = "Find Return";
            findReturnButton.style.width = "100px";
            findReturnButton.classList.add(
              "button",
              "is-small",
              "is-primary",
              "mt-2",
              "has-text-white",
              "has-text-weight-bold",
              "is-size-7"
            );
            findReturnButton.addEventListener("click", () => {
              flight.element = flightItem;
              findReturnFlight(flight, date);
              findReturnButton.remove();
            });
            flightItem.appendChild(findReturnButton);
          } else {
            const { results: returnFlights } = JSON.parse(cachedReturnData);
            flight.element = flightItem;
            displayReturnFlights(flight, returnFlights, date);
          }
        }

        flightList.appendChild(flightItem);
        flight.element = flightItem;
      }
    }
  }
}

async function findReturnFlight(outboundFlight, fallbackDateStr) {
  const origin = outboundFlight.route.split(" to ")[1].split(" (")[0];
  const destination = outboundFlight.route.split(" to ")[0].split(" (")[0];
  const { arrDateObj: outboundArrival } = getFlightTimestamps(outboundFlight, fallbackDateStr);

  const returnDates = [];
  for (let i = 0; i < 4; i++) {
    const date = new Date(outboundArrival);
    date.setDate(outboundArrival.getDate() + i);
    returnDates.push(formatDate(date));
  }

  const returnFlights = [];

  const progressElement = document.createElement("div");
  progressElement.classList.add("return-flight-progress");
  progressElement.style.marginTop = "10px";
  progressElement.style.fontSize = "0.9em";
  progressElement.style.color = "#000";
  outboundFlight.element.appendChild(progressElement);

  let checkedDates = 0;
  const updateProgress = () => {
    progressElement.textContent = `Checking return flights: ${checkedDates} of ${returnDates.length} dates checked...`;
  };

  updateProgress();

  for (const returnDate of returnDates) {
    try {
      const flights = await checkRoute(origin, destination, returnDate);
      if (Array.isArray(flights)) {
        const validReturnFlights = flights.filter((flight) => {
          const { depDateObj } = getFlightTimestamps(flight, returnDate);
          return depDateObj > outboundArrival;
        });
        returnFlights.push(...validReturnFlights.map((f) => ({ ...f, _queriedDate: returnDate })));
      }
    } catch (error) {
      console.error(`Error checking return flight for ${returnDate}:`, error);
    }
    checkedDates++;
    updateProgress();
  }

  progressElement.remove();
  displayReturnFlights(outboundFlight, returnFlights, fallbackDateStr);
  return returnFlights;
}

function calculateTimeAtDestination(outboundFlight, returnFlight, fallbackOutboundDate) {
  const { arrDateObj: outboundArrival } = getFlightTimestamps(outboundFlight, fallbackOutboundDate);
  const { depDateObj: returnDeparture } = getFlightTimestamps(
    returnFlight,
    returnFlight._queriedDate || fallbackOutboundDate
  );

  const timeDiff = returnDeparture - outboundArrival;
  const days = Math.floor(timeDiff / (1000 * 60 * 60 * 24));
  const hours = Math.floor((timeDiff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));

  return `${days} days and ${hours} hours`;
}

function displayReturnFlights(outboundFlight, returnFlights, fallbackOutboundDate) {
  const flightItem = outboundFlight.element;
  if (!flightItem) return;

  const existingReturnFlights = flightItem.querySelector(".return-flights");
  if (existingReturnFlights) {
    existingReturnFlights.remove();
  }

  const returnFlightsDiv = document.createElement("div");
  returnFlightsDiv.classList.add("return-flights");
  returnFlightsDiv.style.marginTop = "15px";
  returnFlightsDiv.style.borderTop = "2px solid #ddd";
  returnFlightsDiv.style.paddingTop = "15px";

  const validReturnFlights = returnFlights.filter((flight) => {
    const timeAtDestination = calculateTimeAtDestination(outboundFlight, flight, fallbackOutboundDate);
    const [days, hours] = timeAtDestination.split(" and ");
    return parseInt(days) > 0 || parseInt(hours) >= 1;
  });

  const header = document.createElement("h4");
  header.textContent = `Return Flights (${validReturnFlights.length} found)`;
  header.style.marginBottom = "15px";
  header.style.fontWeight = "bold";
  returnFlightsDiv.appendChild(header);

  if (validReturnFlights.length === 0) {
    const noFlightsMsg = document.createElement("p");
    noFlightsMsg.textContent = "No valid (>1h until return) flights found within the next 3 days.";
    noFlightsMsg.style.fontStyle = "italic";
    returnFlightsDiv.appendChild(noFlightsMsg);
  } else {
    const flightList = document.createElement("ul");
    flightList.style.listStyleType = "none";
    flightList.style.padding = "0";

    validReturnFlights.forEach((flight) => {
      const returnFlightItem = document.createElement("li");
      returnFlightItem.style.marginBottom = "15px";
      returnFlightItem.style.padding = "10px";
      returnFlightItem.style.border = "1px solid #ddd";
      returnFlightItem.style.borderRadius = "5px";

      const routeDiv = document.createElement("div");
      routeDiv.textContent = `${flight.departureStationText || flight.departureStation} to ${flight.arrivalStationText || flight.arrivalStation} - ${flight.flightCode}`;
      routeDiv.style.fontWeight = "bold";
      routeDiv.style.marginBottom = "5px";

      const dateDiv = document.createElement("div");
      dateDiv.textContent = `Date: ${flight.departureDate || flight._queriedDate}`;
      dateDiv.style.fontSize = "0.9rem";
      dateDiv.style.color = "#4a4a4a";
      dateDiv.style.marginBottom = "5px";

      const detailsDiv = document.createElement("div");
      detailsDiv.style.display = "flex";
      detailsDiv.style.justifyContent = "space-between";
      detailsDiv.style.fontSize = "0.9em";

      const departureDiv = document.createElement("div");
      departureDiv.textContent = `✈️ Departure: ${flight.departure} (${flight.departureOffsetText || ""})`;

      const arrivalDiv = document.createElement("div");
      arrivalDiv.textContent = `🛬 Arrival: ${flight.arrival} (${flight.arrivalOffsetText || ""})`;

      const durationDiv = document.createElement("div");
      durationDiv.textContent = `⏱️ Duration: ${flight.duration}`;

      const timeAtDestinationDiv = document.createElement("div");
      const timeAtDestination = calculateTimeAtDestination(outboundFlight, flight, fallbackOutboundDate);
      timeAtDestinationDiv.textContent = `🕒 Time until return: ${timeAtDestination}`;
      timeAtDestinationDiv.style.fontSize = "0.9em";
      timeAtDestinationDiv.style.color = "#4a4a4a";
      timeAtDestinationDiv.style.marginTop = "5px";

      detailsDiv.appendChild(departureDiv);
      detailsDiv.appendChild(arrivalDiv);
      detailsDiv.appendChild(durationDiv);

      returnFlightItem.appendChild(routeDiv);
      returnFlightItem.appendChild(dateDiv);
      returnFlightItem.appendChild(detailsDiv);
      returnFlightItem.appendChild(timeAtDestinationDiv);
      flightList.appendChild(returnFlightItem);
    });

    returnFlightsDiv.appendChild(flightList);
  }

  flightItem.appendChild(returnFlightsDiv);
}

function displayCacheButton() {
  const cacheButton = document.createElement("button");
  cacheButton.id = "show-cache";
  cacheButton.textContent = "Show Last Results (8h)";
  cacheButton.classList.add("button", "has-background-primary", "ml-2", "has-text-white");

  const searchFlightsButton = document.getElementById("search-flights");
  searchFlightsButton.parentNode.appendChild(cacheButton);
  cacheButton.addEventListener("click", showCachedResults);
}

function getCacheKeys() {
  return Object.keys(localStorage).filter((key) =>
    key.match(/^(DEP|ARR|ROUTE)-[A-Z0-9-]+-\d{4}-\d{2}-\d{2}(-\d+H)?$/)
  );
}

function showCachedResults() {
  const cacheKeys = getCacheKeys();
  const resultsDiv = document.querySelector(".route-list");
  resultsDiv.innerHTML = "";

  const headerContainer = document.createElement("div");
  headerContainer.style.display = "flex";
  headerContainer.style.justifyContent = "space-between";
  headerContainer.style.alignItems = "center";
  headerContainer.style.marginBottom = "4px";

  if (cacheKeys.length !== 0) {
    const header = document.createElement("h2");
    header.textContent = "Last Results (8h)";
    headerContainer.appendChild(header);
    const clearAllButton = document.createElement("button");
    clearAllButton.textContent = "Clear All";
    clearAllButton.classList.add("button", "is-small", "is-danger", "is-light");
    clearAllButton.addEventListener("click", clearAllCachedResults);
    headerContainer.appendChild(clearAllButton);
  }

  resultsDiv.appendChild(headerContainer);

  if (cacheKeys.length === 0) {
    const noResultsMessage = document.createElement("p");
    noResultsMessage.textContent = "Searched flights will appear here.";
    noResultsMessage.style.color = "#0f0f0f";
    resultsDiv.appendChild(noResultsMessage);
    return;
  }

  cacheKeys.forEach((key) => {
    const parts = key.split("-");
    const prefix = parts[0];
    let label = "";
    let year, month, day;

    if (prefix === "ROUTE") {
      [, , , year, month, day] = parts;
      const maxH = parts[6] ? ` (≤${parts[6].toLowerCase()})` : "";
      label = `${parts[1]} → ${parts[2]}${maxH}`;
    } else {
      [, , year, month, day] = parts;
      label = `${prefix === "ARR" ? "To" : "From"} ${parts[1]}`;
    }

    const date = new Date(year, month - 1, day);
    const dayOfWeek = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][date.getDay()];
    const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const formattedDate = `${dayOfWeek}, ${monthNames[date.getMonth()]} ${date.getDate()}`;

    const button = document.createElement("button");
    button.style.marginTop = "5px";
    button.textContent = `${label} - ${formattedDate}`;
    button.classList.add("button", "is-small", "is-light", "mr-2", "mb-2");
    button.addEventListener("click", () => displayCachedResult(key));
    resultsDiv.appendChild(button);
  });
}

function clearAllCachedResults() {
  getCacheKeys().forEach((key) => localStorage.removeItem(key));
  const resultsDiv = document.querySelector(".route-list");
  resultsDiv.innerHTML = "<p>All cached results have been cleared.</p>";
}

function displayCachedResult(key) {
  const cachedData = localStorage.getItem(key);
  if (cachedData) {
    stopAudio();
    const { results, timestamp } = JSON.parse(cachedData);
    const parts = key.split("-");
    const prefix = parts[0];
    let label = "";
    let year, month, day;

    if (prefix === "ROUTE") {
      [, , , year, month, day] = parts;
      const maxH = parts[6] ? `, max ${parts[6].toLowerCase()}` : "";
      label = `${parts[1]} → ${parts[2]}${maxH}`;
    } else {
      [, , year, month, day] = parts;
      label = `${prefix === "ARR" ? "arriving at" : "departing from"} ${parts[1]}`;
    }
    const date = `${year}-${month}-${day}`;

    const resultsDiv = document.querySelector(".route-list");
    resultsDiv.innerHTML = "";

    const cacheInfoDiv = document.createElement("div");
    cacheInfoDiv.style.backgroundColor = "#e6f7ff";
    cacheInfoDiv.style.border = "1px solid #91d5ff";
    cacheInfoDiv.style.borderRadius = "4px";
    cacheInfoDiv.style.padding = "10px";
    cacheInfoDiv.style.marginBottom = "15px";

    const dateObj = new Date(year, month - 1, day);
    const formattedDate = dateObj.toLocaleDateString("en-US", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    });

    cacheInfoDiv.innerHTML = `<p>Showing cached results (${label}) on ${formattedDate}</p>
                              <p>Cache date: ${new Date(timestamp).toLocaleString()}</p>`;

    const refreshButton = document.createElement("button");
    refreshButton.textContent = "♻️ Refresh Cache";
    refreshButton.style.marginTop = "10px";
    refreshButton.classList.add("button", "is-small", "is-info", "is-light");
    refreshButton.addEventListener("click", () => {
      clearCache(key);
      checkAllRoutes();
    });

    cacheInfoDiv.appendChild(refreshButton);
    resultsDiv.appendChild(cacheInfoDiv);

    displayResults({ [date]: results }, false, key);
  } else {
    alert("Cached data not found.");
  }
}

function checkCacheValidity() {
  const eightHoursInMs = 8 * 60 * 60 * 1000;
  getCacheKeys().forEach((key) => {
    const cachedData = localStorage.getItem(key);
    if (cachedData) {
      const { timestamp } = JSON.parse(cachedData);
      if (Date.now() - timestamp >= eightHoursInMs) {
        clearCache(key);
      }
    }
  });
}

function isPageDataValid() {
  const pageData = localStorage.getItem("wizz_page_data");
  if (pageData) {
    const data = JSON.parse(pageData);
    const eightHoursInMs = 8 * 60 * 60 * 1000;
    return Date.now() - data.timestamp < eightHoursInMs;
  }
  return false;
}

function updateUIForMode(mode) {
  const airportLabel = document.getElementById("airport-label");
  const destinationCol = document.getElementById("destination-column");
  const maxLayoverCol = document.getElementById("max-layover-column");
  const forceLayoverContainer = document.getElementById("force-layover-container");

  if (mode === "arrival") {
    airportLabel.textContent = "Arrival Airport";
    destinationCol.style.display = "none";
    maxLayoverCol.style.display = "none";
    forceLayoverContainer.style.display = "none";
  } else if (mode === "route") {
    airportLabel.textContent = "Origin (A)";
    destinationCol.style.display = "block";
    maxLayoverCol.style.display = "block";
    forceLayoverContainer.style.display = "block";
  } else {
    airportLabel.textContent = "Departure Airport";
    destinationCol.style.display = "none";
    maxLayoverCol.style.display = "none";
    forceLayoverContainer.style.display = "none";
  }
}

document.addEventListener("DOMContentLoaded", () => {
  checkCacheValidity();
  const checkFlightsButton = document.getElementById("search-flights");
  const stopSearchButton = document.getElementById("stop-search");
  const routeListElement = document.querySelector(".route-list");
  const airportInput = document.getElementById("airport-input");
  const destinationInput = document.getElementById("destination-input");
  const delayInput = document.getElementById("delay-input");
  const maxLayoverInput = document.getElementById("max-layover-input");
  const audioCheckbox = document.getElementById("play-audio-checkbox");
  const modeRadios = document.querySelectorAll('input[name="search-mode"]');

  // Populate multi-day checkboxes (4 days starting today)
  const dateCheckboxesContainer = document.getElementById("date-checkboxes");
  const today = new Date();
  for (let i = 0; i < 4; i++) {
    const date = new Date(today);
    date.setDate(today.getDate() + i);
    const isoDate = formatDate(date);
    const labelText = date.toLocaleDateString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
    });

    const pill = document.createElement("label");
    pill.className = "date-pill";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.name = "flight-date";
    cb.value = isoDate;
    cb.style.marginRight = "4px";
    if (i === 0) cb.checked = true;

    pill.appendChild(cb);
    pill.appendChild(document.createTextNode(labelText));
    dateCheckboxesContainer.appendChild(pill);
  }

  // Restore saved delay (defaults to 3000ms)
  const savedDelay = localStorage.getItem("requestDelay");
  if (savedDelay && delayInput) {
    delayInput.value = savedDelay;
  }
  if (delayInput) {
    delayInput.addEventListener("input", () => {
      localStorage.setItem("requestDelay", delayInput.value);
    });
  }

  // Restore saved max layover (defaults to 36h)
  const savedMaxLayover = localStorage.getItem("maxLayoverHours");
  if (savedMaxLayover && maxLayoverInput) {
    maxLayoverInput.value = savedMaxLayover;
  }
  if (maxLayoverInput) {
    maxLayoverInput.addEventListener("input", () => {
      localStorage.setItem("maxLayoverHours", maxLayoverInput.value);
    });
  }

  // Handle mode switching
  const savedMode = localStorage.getItem("searchMode") || "departure";
  modeRadios.forEach((radio) => {
    if (radio.value === savedMode) {
      radio.checked = true;
      updateUIForMode(savedMode);
    }
    radio.addEventListener("change", (e) => {
      const mode = e.target.value;
      localStorage.setItem("searchMode", mode);
      updateUIForMode(mode);
    });
  });

  audioCheckbox.addEventListener("change", () => {
    stopAudio();
  });

  const lastAirport = localStorage.getItem("lastAirport");
  if (lastAirport) airportInput.value = lastAirport;
  airportInput.addEventListener("input", () => {
    localStorage.setItem("lastAirport", airportInput.value.toUpperCase());
  });

  const lastDest = localStorage.getItem("lastDestAirport");
  if (lastDest) destinationInput.value = lastDest;
  destinationInput.addEventListener("input", () => {
    localStorage.setItem("lastDestAirport", destinationInput.value.toUpperCase());
  });

  if (stopSearchButton) {
    stopSearchButton.addEventListener("click", stopCurrentSearch);
  }

  if (checkFlightsButton) {
    checkFlightsButton.addEventListener("click", () => {
      if (audioCheckbox.checked) {
        const existingPlayer = document.getElementById("background-music");
        if (!existingPlayer) {
          const audioPlayer = document.createElement("audio");
          audioPlayer.id = "background-music";
          audioPlayer.controls = true;
          audioPlayer.loop = true;
          audioPlayer.style.position = "fixed";
          audioPlayer.style.bottom = "10px";
          audioPlayer.style.right = "10px";
          audioPlayer.style.zIndex = "1000";
          audioPlayer.style.width = "150px";
          audioPlayer.style.height = "30px";
          audioPlayer.controlsList = "nodownload noplaybackrate nofullscreen noremoteplayback";

          const source = document.createElement("source");
          source.src = "assets/background-music.mp3";
          source.type = "audio/mpeg";

          audioPlayer.appendChild(source);
          document.body.appendChild(audioPlayer);
          audioPlayer.play();
        }
      }

      checkAllRoutes().catch((error) => {
        console.error("Error in checkAllRoutes:", error);
        if (routeListElement) {
          routeListElement.innerHTML = `<p>Error: ${error.message}</p>`;
        }
      });
    });
  }

  displayCacheButton();

  if (!isPageDataValid()) {
    localStorage.removeItem("wizz_page_data");
  }
});