console.log("popup.js loaded");

function getSearchMode() {
  const selected = document.querySelector('input[name="search-mode"]:checked');
  return selected ? selected.value : "departure";
}

function getJitteredDelay() {
  const delayInput = document.getElementById("delay-input");
  const baseDelay = delayInput ? parseInt(delayInput.value, 10) || 1500 : 1500;
  // Enforce a safe minimum of 500ms and apply +/- 20% random jitter
  const safeBase = Math.max(500, baseDelay);
  const jitter = safeBase * 0.2;
  return Math.floor(safeBase - jitter + Math.random() * (jitter * 2));
}

function extractConnectedAirports(routes, airportCode, mode) {
  if (mode === "departure") {
    const routeObj = routes.find(
      (route) => route.departureStation.id === airportCode
    );
    if (routeObj && routeObj.arrivalStations) {
      return routeObj.arrivalStations.map((station) => station.id);
    }
    return null;
  } else {
    // Arrival mode: find all departureStations that include airportCode in their arrivalStations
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

async function fetchConnectedAirports(airportCode, mode) {
  const pageData = localStorage.getItem("wizz_page_data");
  if (pageData) {
    const data = JSON.parse(pageData);
    const oneHourInMs = 60 * 60 * 1000;
    if (Date.now() - data.timestamp < oneHourInMs && data.routes) {
      console.log("Using cached routes data");
      const connected = extractConnectedAirports(data.routes, airportCode, mode);
      if (connected) {
        console.log(`Connected airports (${mode}) for ${airportCode}:`, connected);
        return connected;
      }
    }
  }

  return new Promise((resolve, reject) => {
    chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
      const currentTab = tabs[0];
      if (currentTab && currentTab.url && currentTab.url.includes("multipass.wizzair.com")) {
        chrome.tabs.sendMessage(
          currentTab.id,
          { action: "getDestinations", origin: airportCode },
          function (response) {
            if (response && response.routes) {
              const existingData = JSON.parse(localStorage.getItem("wizz_page_data") || "{}");
              existingData.routes = response.routes;
              existingData.timestamp = Date.now();
              localStorage.setItem("wizz_page_data", JSON.stringify(existingData));

              const connected = extractConnectedAirports(response.routes, airportCode, mode);
              if (connected) {
                console.log(`Connected airports (${mode}) for ${airportCode}:`, connected);
                resolve(connected);
              } else {
                const directionText = mode === "departure" ? "from" : "to";
                reject(new Error(`No routes found ${directionText} ${airportCode}`));
              }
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

async function getDynamicUrl() {
  const pageData = localStorage.getItem("wizz_page_data");
  if (pageData) {
    const data = JSON.parse(pageData);
    const oneHourInMs = 60 * 60 * 1000;
    if (Date.now() - data.timestamp < oneHourInMs && data.dynamicUrl) {
      console.log("Using cached dynamic URL");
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
            const pageData = JSON.parse(
              localStorage.getItem("wizz_page_data") || "{}"
            );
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

async function checkRoute(origin, destination, date) {
  try {
    const delay = getJitteredDelay();
    await new Promise((resolve) => setTimeout(resolve, delay));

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
      console.log("Using cached headers");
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
      } else {
        console.log("Failed to get headers from the page, using defaults");
      }
    }

    const fetchResponse = await fetch(dynamicUrl, {
      method: "POST",
      headers: headers,
      body: JSON.stringify(data),
    });

    if (!fetchResponse.ok) {
      throw new Error(`HTTP error! status: ${fetchResponse.status}`);
    }

    const responseData = await fetchResponse.json();
    return responseData.flightsOutbound || [];
  } catch (error) {
    console.error("Error in checkRoute:", error);
    if (error.message.includes("429")) {
      document.querySelector("#rate-limited-message").style.display = "block";
    }
    throw error;
  }
}

function buildCacheKey(mode, airport, date) {
  const prefix = mode === "arrival" ? "ARR" : "DEP";
  return `${prefix}-${airport}-${date}`;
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

async function checkAllRoutes() {
  console.log("checkAllRoutes started");

  const audioCheckbox = document.getElementById("play-audio-checkbox");
  const audioPlayer = document.getElementById("background-music");
  if (audioCheckbox.checked && audioPlayer) {
    audioPlayer.play();
  }

  const airportInput = document.getElementById("airport-input");
  const dateSelect = document.getElementById("date-select");
  const targetAirport = airportInput.value.trim().toUpperCase();
  const selectedDate = dateSelect.value;
  const mode = getSearchMode();

  if (!targetAirport) {
    alert(`Please enter ${mode === "arrival" ? "an arrival" : "a departure"} airport code.`);
    return;
  }

  let routeListElement = document.querySelector(".route-list");
  document.querySelector("#rate-limited-message").style.display = "none";
  routeListElement.innerHTML = "";

  const currentCacheKey = buildCacheKey(mode, targetAirport, selectedDate);
  const cachedResults = getCachedResults(currentCacheKey);

  if (cachedResults) {
    console.log("Using cached results");
    displayResults({ [selectedDate]: cachedResults }, false, currentCacheKey);
    const cacheNotification = document.createElement("div");
    cacheNotification.textContent =
      'Using cached results. Click the "Refresh Cache" button to fetch new data.';
    cacheNotification.style.backgroundColor = "#e6f7ff";
    cacheNotification.style.border = "1px solid #91d5ff";
    cacheNotification.style.borderRadius = "4px";
    cacheNotification.style.padding = "10px";
    cacheNotification.style.marginBottom = "15px";
    routeListElement.insertBefore(
      cacheNotification,
      routeListElement.firstChild
    );

    if (audioPlayer) {
      audioPlayer.pause();
      audioPlayer.remove();
    }
    return;
  }

  const flightsByDate = {};

  if (!routeListElement) {
    console.error("Error: .route-list element not found in the DOM");
    return;
  }

  try {
    const connectedAirports = await fetchConnectedAirports(targetAirport, mode);
    console.log("Fetched connected airports:", connectedAirports);

    const progressElement = document.createElement("div");
    progressElement.id = "progress";
    progressElement.style.marginBottom = "10px";
    routeListElement.insertBefore(progressElement, routeListElement.firstChild);

    const results = [];
    let completedRoutes = 0;
    let isRateLimited = false;

    for (const otherAirport of connectedAirports) {
      if (isRateLimited) break;

      if (completedRoutes > 0 && completedRoutes % 25 === 0) {
        progressElement.textContent = `Taking a 15 second break to avoid rate limiting...`;
        await new Promise((resolve) => setTimeout(resolve, 15000));
      }

      // Assign origin and destination based on search mode
      const origin = mode === "departure" ? targetAirport : otherAirport;
      const destination = mode === "departure" ? otherAirport : targetAirport;

      progressElement.textContent = `Checking ${origin} to ${destination}... ${completedRoutes}/${connectedAirports.length}`;

      try {
        const flights = await checkRoute(origin, destination, selectedDate);
        if (flights && flights.length > 0) {
          flights.forEach((flight) => {
            const flightInfo = {
              route: `${origin} (${flight.departureStationText}) to ${destination} (${flight.arrivalStationText}) - ${flight.flightCode}`,
              date: flight.departureDate,
              departure: `${flight.departure} (${flight.departureOffsetText})`,
              arrival: `${flight.arrival} (${flight.arrivalOffsetText})`,
              duration: flight.duration,
            };

            results.push(flightInfo);

            if (!flightsByDate[selectedDate]) {
              flightsByDate[selectedDate] = [];
            }
            flightsByDate[selectedDate].push(flightInfo);
            displayResults(flightsByDate, true, currentCacheKey);
          });
        }
      } catch (error) {
        console.error(
          `Error processing ${origin} to ${destination} on ${selectedDate}:`,
          error.message
        );

        if (
          error.message.includes("429") ||
          error.message.includes("Rate limited")
        ) {
          isRateLimited = true;
          document.querySelector("#rate-limited-message").style.display =
            "block";
          break;
        }
      }

      completedRoutes++;
    }

    progressElement.remove();

    if (!isRateLimited) {
      if (results.length === 0) {
        routeListElement.innerHTML = `<p class="is-size-4 has-text-centered">No flights available for ${selectedDate}.</p>`;
      } else {
        setCachedResults(currentCacheKey, flightsByDate[selectedDate]);
        displayResults(flightsByDate, false, currentCacheKey);
      }

      const activeAudio = document.getElementById("background-music");
      if (activeAudio) {
        activeAudio.pause();
        activeAudio.remove();
      }
    }
  } catch (error) {
    console.error("An error occurred:", error.message);
    routeListElement.innerHTML = `<p>Error: ${error.message}</p>`;

    const activeAudio = document.getElementById("background-music");
    if (activeAudio) {
      activeAudio.pause();
      activeAudio.remove();
    }
  }
}

function formatDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function displayResults(flightsByDate, append = false, currentCacheKey = null) {
  const resultsDiv = document.querySelector(".route-list");
  if (!resultsDiv) {
    console.error("Error: .route-list element not found in the DOM");
    return;
  }

  if (!append) {
    resultsDiv.innerHTML = "";
  }

  resultsDiv.style.fontFamily = "Arial, sans-serif";
  resultsDiv.style.maxWidth = "600px";
  resultsDiv.style.margin = "0 auto";

  const mode = getSearchMode();
  const airport = document.getElementById("airport-input").value.trim().toUpperCase();

  for (const [date, flights] of Object.entries(flightsByDate)) {
    if (flights.length > 0) {
      const resolvedKey = currentCacheKey || buildCacheKey(mode, airport, date);

      let dateHeader = append
        ? resultsDiv.querySelector(`h3[data-date="${date}"]`)
        : null;
      let flightList = append
        ? resultsDiv.querySelector(`ul[data-date="${date}"]`)
        : null;

      if (!dateHeader) {
        dateHeader = document.createElement("h3");
        dateHeader.setAttribute("data-date", date);
        dateHeader.style.display = "flex";
        dateHeader.style.justifyContent = "space-between";
        dateHeader.style.alignItems = "center";
        dateHeader.style.backgroundColor = "#f0f0f0";
        dateHeader.style.padding = "10px";
        dateHeader.style.borderRadius = "5px";

        const dateText = document.createElement("span");
        dateText.textContent = new Date(date).toLocaleDateString("en-US", {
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

      const flightsToProcess = append ? [flights[flights.length - 1]] : flights;

      for (const flight of flightsToProcess) {
        const flightItem = document.createElement("li");
        flightItem.style.marginBottom = "15px";
        flightItem.style.padding = "10px";
        flightItem.style.border = "1px solid #ddd";
        flightItem.style.borderRadius = "5px";
        flightItem.style.display = "flex";
        flightItem.style.flexDirection = "column";
        flightItem.style.gap = "5px";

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
            findReturnFlight(flight);
            findReturnButton.remove();
          });
          flightItem.appendChild(findReturnButton);
        } else if (cachedReturnData) {
          const { results: returnFlights } = JSON.parse(cachedReturnData);
          flight.element = flightItem;
          displayReturnFlights(flight, returnFlights);
        }

        flightList.appendChild(flightItem);
        flight.element = flightItem;
      }
    }
  }
}

async function findReturnFlight(outboundFlight) {
  const origin = outboundFlight.route.split(" to ")[1].split(" (")[0];
  const destination = outboundFlight.route.split(" to ")[0].split(" (")[0];
  const outboundDate = new Date(outboundFlight.date);
  const outboundArrivalTime = outboundFlight.arrival.split(" (")[0];

  const returnDates = [];
  for (let i = 0; i < 4; i++) {
    const date = new Date(outboundDate);
    date.setDate(outboundDate.getDate() + i);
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
    console.log(`Checking return flights for ${returnDate}`);
    try {
      const flights = await checkRoute(origin, destination, returnDate);
      if (Array.isArray(flights)) {
        const validReturnFlights = flights.filter((flight) => {
          const [flightHours, flightMinutes] = flight.departure
            .split(" (")[0]
            .split(":");
          const flightDate = new Date(returnDate);
          flightDate.setHours(
            parseInt(flightHours, 10),
            parseInt(flightMinutes, 10),
            0,
            0
          );

          const [outboundHours, outboundMinutes] =
            outboundArrivalTime.split(":");
          const outboundArrival = new Date(outboundDate);
          outboundArrival.setHours(
            parseInt(outboundHours, 10),
            parseInt(outboundMinutes, 10),
            0,
            0
          );
          return flightDate > outboundArrival;
        });
        returnFlights.push(...validReturnFlights);
      }
    } catch (error) {
      console.error(`Error checking return flight for ${returnDate}:`, error);
    }
    checkedDates++;
    updateProgress();
  }

  progressElement.remove();
  displayReturnFlights(outboundFlight, returnFlights);

  return returnFlights;
}

function calculateTimeAtDestination(outboundFlight, returnFlight) {
  const outboundArrival = new Date(
    `${outboundFlight.date} ${outboundFlight.arrival.split(" (")[0]}`
  );
  const returnDeparture = new Date(
    `${returnFlight.departureDate} ${returnFlight.departure.split(" (")[0]}`
  );

  const timeDiff = returnDeparture - outboundArrival;
  const days = Math.floor(timeDiff / (1000 * 60 * 60 * 24));
  const hours = Math.floor(
    (timeDiff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60)
  );

  return `${days} days and ${hours} hours`;
}

function displayReturnFlights(outboundFlight, returnFlights) {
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
    const timeAtDestination = calculateTimeAtDestination(
      outboundFlight,
      flight
    );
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
    noFlightsMsg.textContent =
      "No valid (>1h until return) flights found within the next 3 days.";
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
      routeDiv.textContent = `${
        flight.departureStationText || flight.departureStation
      } to ${flight.arrivalStationText || flight.arrivalStation} - ${
        flight.flightCode
      }`;
      routeDiv.style.fontWeight = "bold";
      routeDiv.style.marginBottom = "5px";

      const dateDiv = document.createElement("div");
      dateDiv.textContent = `Date: ${new Date(
        flight.departureDate
      ).toLocaleDateString()}`;
      dateDiv.style.fontSize = "0.9rem";
      dateDiv.style.color = "#4a4a4a";
      dateDiv.style.marginBottom = "5px";

      const detailsDiv = document.createElement("div");
      detailsDiv.style.display = "flex";
      detailsDiv.style.justifyContent = "space-between";
      detailsDiv.style.fontSize = "0.9em";

      const departureDiv = document.createElement("div");
      departureDiv.textContent = `✈️ Departure: ${flight.departure} (${
        flight.departureOffsetText || ""
      })`;

      const arrivalDiv = document.createElement("div");
      arrivalDiv.textContent = `🛬 Arrival: ${flight.arrival} (${
        flight.arrivalOffsetText || ""
      })`;

      const durationDiv = document.createElement("div");
      durationDiv.textContent = `⏱️ Duration: ${flight.duration}`;

      const timeAtDestinationDiv = document.createElement("div");
      const timeAtDestination = calculateTimeAtDestination(
        outboundFlight,
        flight
      );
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
  cacheButton.classList.add(
    "button",
    "has-background-primary",
    "mb-4",
    "ml-2",
    "has-text-white"
  );

  const searchFlightsButton = document.getElementById("search-flights");
  searchFlightsButton.parentNode.insertBefore(
    cacheButton,
    searchFlightsButton.nextSibling
  );

  cacheButton.addEventListener("click", showCachedResults);
}

function showCachedResults() {
  const cacheKeys = Object.keys(localStorage).filter((key) =>
    key.match(/^(DEP|ARR)-[A-Z]+-\d{4}-\d{2}-\d{2}$/)
  );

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
    const [prefix, airport, year, month, day] = key.split("-");
    const date = new Date(year, month - 1, day);
    const dayOfWeek = [
      "Sunday",
      "Monday",
      "Tuesday",
      "Wednesday",
      "Thursday",
      "Friday",
      "Saturday",
    ][date.getDay()];
    const monthNames = [
      "Jan",
      "Feb",
      "Mar",
      "Apr",
      "May",
      "Jun",
      "Jul",
      "Aug",
      "Sep",
      "Oct",
      "Nov",
      "Dec",
    ];
    const formattedDate = `${dayOfWeek}, ${
      monthNames[date.getMonth()]
    } ${date.getDate()}`;
    const labelPrefix = prefix === "ARR" ? "To" : "From";

    const button = document.createElement("button");
    button.style.marginTop = "5px";
    button.textContent = `${labelPrefix} ${airport} - ${formattedDate}`;
    button.classList.add("button", "is-small", "is-light", "mr-2", "mb-2");
    button.addEventListener("click", () => displayCachedResult(key));
    resultsDiv.appendChild(button);
  });
}

function clearAllCachedResults() {
  const cacheKeys = Object.keys(localStorage).filter((key) =>
    key.match(/^(DEP|ARR)-[A-Z]+-\d{4}-\d{2}-\d{2}$/)
  );

  cacheKeys.forEach((key) => {
    localStorage.removeItem(key);
  });

  const resultsDiv = document.querySelector(".route-list");
  resultsDiv.innerHTML = "<p>All cached results have been cleared.</p>";
}

function displayCachedResult(key) {
  const cachedData = localStorage.getItem(key);
  if (cachedData) {
    const audioPlayer = document.getElementById("background-music");
    if (audioPlayer) {
      audioPlayer.pause();
      audioPlayer.remove();
    }

    const { results, timestamp } = JSON.parse(cachedData);
    const [prefix, airport, year, month, day] = key.split("-");
    const date = `${year}-${month}-${day}`;
    const directionLabel = prefix === "ARR" ? "arriving at" : "departing from";

    const resultsDiv = document.querySelector(".route-list");
    resultsDiv.innerHTML = "";

    const cacheNotification = document.createElement("div");
    cacheNotification.textContent =
      'Using cached results. Click the "Refresh Cache" button to fetch new data.';
    cacheNotification.style.backgroundColor = "#e6f7ff";
    cacheNotification.style.border = "1px solid #91d5ff";
    cacheNotification.style.borderRadius = "4px";
    cacheNotification.style.padding = "10px";
    cacheNotification.style.marginBottom = "15px";

    const cacheInfoDiv = document.createElement("div");
    cacheInfoDiv.style.backgroundColor = "#e6f7ff";
    cacheInfoDiv.style.border = "1px solid #91d5ff";
    cacheInfoDiv.style.borderRadius = "4px";
    cacheInfoDiv.style.padding = "10px";
    cacheInfoDiv.style.marginBottom = "15px";

    const dateObj = new Date(date);
    const formattedDate = dateObj.toLocaleDateString("en-US", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    });

    cacheInfoDiv.innerHTML = `<p>Showing cached results ${directionLabel} ${airport} on ${formattedDate}</p>
                              <p>Cache date: ${new Date(
                                timestamp
                              ).toLocaleString()}</p>`;

    const refreshButton = document.createElement("button");
    refreshButton.textContent = "♻️ Refresh Cache";
    refreshButton.style.marginTop = "10px";
    refreshButton.classList.add("button", "is-small", "is-info", "is-light");
    refreshButton.addEventListener("click", () => {
      clearCache(key);
      checkAllRoutes();
    });

    cacheInfoDiv.appendChild(refreshButton);
    cacheInfoDiv.appendChild(cacheNotification);
    resultsDiv.appendChild(cacheInfoDiv);

    displayResults({ [date]: results }, false, key);

    results.forEach(async (flight) => {
      const returnCacheKey = `${key}-return-${flight.route}`;
      const cachedReturnData = localStorage.getItem(returnCacheKey);
      if (cachedReturnData) {
        const { results: returnFlights } = JSON.parse(cachedReturnData);
        displayReturnFlights(flight, returnFlights);
      }
    });
  } else {
    alert("Cached data not found.");
  }
}

function checkCacheValidity() {
  const cacheKeys = Object.keys(localStorage).filter((key) =>
    key.match(/^(DEP|ARR)-[A-Z]+-\d{4}-\d{2}-\d{2}$/)
  );
  const eightHoursInMs = 8 * 60 * 60 * 1000;

  cacheKeys.forEach((key) => {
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

document.addEventListener("DOMContentLoaded", () => {
  console.log("DOM content loaded");
  checkCacheValidity();
  const checkFlightsButton = document.getElementById("search-flights");
  const routeListElement = document.querySelector(".route-list");
  const airportInput = document.getElementById("airport-input");
  const airportLabel = document.getElementById("airport-label");
  const delayInput = document.getElementById("delay-input");
  const audioCheckbox = document.getElementById("play-audio-checkbox");
  const modeRadios = document.querySelectorAll('input[name="search-mode"]');

  // Restore saved delay
  const savedDelay = localStorage.getItem("requestDelay");
  if (savedDelay && delayInput) {
    delayInput.value = savedDelay;
  }
  if (delayInput) {
    delayInput.addEventListener("input", () => {
      localStorage.setItem("requestDelay", delayInput.value);
    });
  }

  // Handle Departure vs Arrival radio toggle
  const savedMode = localStorage.getItem("searchMode") || "departure";
  modeRadios.forEach((radio) => {
    if (radio.value === savedMode) {
      radio.checked = true;
      airportLabel.textContent =
        savedMode === "arrival" ? "Arrival Airport" : "Departure Airport";
    }
    radio.addEventListener("change", (e) => {
      const mode = e.target.value;
      localStorage.setItem("searchMode", mode);
      airportLabel.textContent =
        mode === "arrival" ? "Arrival Airport" : "Departure Airport";
    });
  });

  audioCheckbox.addEventListener("change", () => {
    const existingPlayer = document.getElementById("background-music");
    if (existingPlayer) {
      existingPlayer.remove();
    }
  });

  const lastAirport = localStorage.getItem("lastAirport");
  if (lastAirport) {
    airportInput.value = lastAirport;
  }

  airportInput.addEventListener("input", () => {
    localStorage.setItem("lastAirport", airportInput.value.toUpperCase());
  });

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
          audioPlayer.style.transform = "none";
          audioPlayer.style.zIndex = "1000";
          audioPlayer.style.width = "150px";
          audioPlayer.style.height = "30px";
          audioPlayer.controlsList =
            "nodownload noplaybackrate nofullscreen noremoteplayback";
          audioPlayer.style.webkitMediaControls = "play current-time";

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

document.addEventListener("DOMContentLoaded", function () {
  const dateSelect = document.getElementById("date-select");
  const today = new Date();

  for (let i = 0; i < 4; i++) {
    const date = new Date(today);
    date.setDate(today.getDate() + i);

    const option = document.createElement("option");
    option.value = date.toISOString().split("T")[0];
    option.textContent = date.toLocaleDateString("en-US", {
      weekday: "long",
      month: "short",
      day: "numeric",
    });

    dateSelect.appendChild(option);
  }
});