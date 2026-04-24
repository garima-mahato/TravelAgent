// ============================================================
//  TOOL IMPLEMENTATIONS
// ============================================================

/**
 * Tool 1: get_weather_forecast
 * Uses Open-Meteo (free, no key) + geocoding API
 */
async function get_weather_forecast({ city, month }) {
  try {
    // Step 1: Geocode city to lat/lon
    const geoRes = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en&format=json`
    );
    const geoData = await geoRes.json();
    if (!geoData.results || geoData.results.length === 0) {
      return { error: `Could not find coordinates for city: ${city}` };
    }
    const { latitude, longitude, country } = geoData.results[0];

    // Step 2: Use archive API with last year data for the target month
    // This always works regardless of how far in the future the travel month is
    const monthNum = typeof month === "number" ? month : monthNameToNum(month);
    const lastYear = new Date().getFullYear() - 1;
    const startDate = `${lastYear}-${String(monthNum).padStart(2, "0")}-01`;
    const endDate = `${lastYear}-${String(monthNum).padStart(2, "0")}-${daysInMonth(monthNum, lastYear)}`;

    const weatherRes = await fetch(
      `https://archive-api.open-meteo.com/v1/archive?latitude=${latitude}&longitude=${longitude}` +
      `&daily=temperature_2m_max,temperature_2m_min,precipitation_sum` +
      `&timezone=auto&start_date=${startDate}&end_date=${endDate}`
    );
    const weatherData = await weatherRes.json();

    if (!weatherData.daily || !weatherData.daily.temperature_2m_max) {
      // Fallback to curated climate data so the agent never gets stuck
      return getClimateFallback(city, monthNum);
    }

    const temps_max = weatherData.daily.temperature_2m_max;
    const temps_min = weatherData.daily.temperature_2m_min;
    const precip = weatherData.daily.precipitation_sum;

    const avgMax = (temps_max.reduce((a, b) => a + b, 0) / temps_max.length).toFixed(1);
    const avgMin = (temps_min.reduce((a, b) => a + b, 0) / temps_min.length).toFixed(1);
    const totalPrecip = precip.reduce((a, b) => a + b, 0).toFixed(1);
    const rainyDays = precip.filter(p => p > 2).length;

    const condition = getWeatherCondition(parseFloat(avgMax), rainyDays);

    return {
      city,
      country,
      month: monthNumToName(monthNum),
      avg_high_celsius: parseFloat(avgMax),
      avg_low_celsius: parseFloat(avgMin),
      total_precipitation_mm: parseFloat(totalPrecip),
      rainy_days: rainyDays,
      condition,
      packing_tips: getPackingTips(parseFloat(avgMax), rainyDays),
      best_time_of_day: getBestTime(parseFloat(avgMax), rainyDays)
    };
  } catch (err) {
    return { error: `Weather fetch failed: ${err.message}` };
  }
}

/**
 * Tool 2: search_attractions
 * Uses a rich curated dataset for major destinations + Open-Meteo for timing hints
 */
async function search_attractions({ city, category, limit = 6 }) {
  const key = city.toLowerCase().trim();
  const db = getAttractionsDatabase();

  // Try to find matching city
  let cityData = db[key];
  if (!cityData) {
    // Fuzzy match
    const found = Object.keys(db).find(k => key.includes(k) || k.includes(key));
    cityData = found ? db[found] : null;
  }

  if (!cityData) {
    // Return generic placeholder for unknown cities
    return {
      city,
      category,
      attractions: generateGenericAttractions(city, category),
      note: "Using AI-generated suggestions — verify locally"
    };
  }

  const cat = category.toLowerCase();
  let results = [];

  // Map category to database keys
  if (cat.includes("food") || cat.includes("eat") || cat.includes("restaurant") || cat.includes("culinary")) {
    results = cityData.food || [];
  } else if (cat.includes("temple") || cat.includes("religious") || cat.includes("spiritual") || cat.includes("worship")) {
    results = cityData.temples || [];
  } else if (cat.includes("nature") || cat.includes("park") || cat.includes("outdoor")) {
    results = cityData.nature || [];
  } else if (cat.includes("museum") || cat.includes("art") || cat.includes("culture") || cat.includes("histor")) {
    results = cityData.culture || [];
  } else if (cat.includes("nightlife") || cat.includes("bar") || cat.includes("entertainment")) {
    results = cityData.nightlife || [];
  } else if (cat.includes("shopping")) {
    results = cityData.shopping || [];
  } else {
    // Return top picks from all categories
    Object.values(cityData).forEach(arr => { if (Array.isArray(arr)) results.push(...arr.slice(0, 2)); });
  }

  return {
    city,
    category,
    total_found: results.length,
    attractions: results.slice(0, limit),
    tips: cityData.general_tips || []
  };
}

/**
 * Tool 3: build_day_plan
 * Constructs a full itinerary from weather + attractions data
 */
async function build_day_plan({ city, days, attractions, weather, interests }) {
  if (!attractions || attractions.length === 0) {
    return { error: "No attractions provided to build a plan" };
  }

  // Sort attractions by rating
  const sorted = [...attractions].sort((a, b) => (b.rating || 0) - (a.rating || 0));

  // Distribute attractions across days (3-4 per day)
  const itinerary = [];
  let attractionIndex = 0;
  const attrsPerDay = Math.ceil(sorted.length / days);

  for (let day = 1; day <= days; day++) {
    const dayAttractions = sorted.slice(attractionIndex, attractionIndex + Math.min(attrsPerDay, 4));
    attractionIndex += dayAttractions.length;

    // Build time slots based on weather
    const slots = buildTimeSlots(dayAttractions, weather);

    itinerary.push({
      day,
      theme: getDayTheme(dayAttractions, day),
      morning: slots.morning,
      afternoon: slots.afternoon,
      evening: slots.evening,
      travel_tip: getDayTip(weather, day),
      estimated_budget_usd: estimateBudget(dayAttractions)
    });
  }

  const totalBudget = itinerary.reduce((sum, d) => sum + d.estimated_budget_usd, 0);

  return {
    city,
    total_days: days,
    weather_summary: weather
      ? `${weather.condition} — avg ${weather.avg_high_celsius}°C highs`
      : "Check local forecasts",
    itinerary,
    total_estimated_budget_usd: totalBudget,
    general_advice: getGeneralAdvice(city, weather, interests)
  };
}

// ============================================================
//  CLIMATE FALLBACK (curated data for popular destinations)
// ============================================================

function getClimateFallback(city, monthNum) {
  const key = city.toLowerCase().trim();
  // avg_high, avg_low, rainy_days per month [Jan..Dec]
  const climates = {
    tokyo:     { highs:[10,11,14,19,24,27,31,32,28,22,17,12], lows:[2,3,6,11,16,20,24,25,21,15,9,4],  rain:[5,6,9,11,12,14,14,10,13,11,8,5] },
    paris:     { highs:[7,8,12,16,20,23,25,25,21,16,10,7],    lows:[2,2,4,7,11,14,16,16,13,9,5,2],    rain:[10,8,9,8,8,7,6,7,7,9,9,10] },
    bali:      { highs:[30,30,30,31,31,31,31,31,32,32,31,30], lows:[24,24,24,24,23,22,22,22,23,24,24,24], rain:[20,16,14,10,5,3,2,2,3,8,13,18] },
    barcelona: { highs:[13,14,16,18,22,26,29,29,26,21,16,13], lows:[5,6,8,10,14,18,21,21,18,14,9,6],  rain:[6,5,7,8,7,5,3,4,7,8,7,6] },
    dubai:     { highs:[24,25,28,33,38,40,41,41,38,35,30,26], lows:[14,15,18,22,27,29,31,31,27,23,19,15], rain:[1,1,1,0,0,0,0,0,0,0,1,1] },
    london:    { highs:[8,8,11,14,18,21,23,23,20,15,11,8],    lows:[2,2,4,6,9,12,14,14,12,8,5,3],     rain:[15,11,11,10,11,9,8,10,11,13,14,15] },
    rome:      { highs:[12,13,15,19,24,28,31,31,27,22,16,12], lows:[3,4,6,9,13,17,20,20,17,12,8,4],   rain:[7,7,7,6,5,3,1,2,5,7,9,8] },
    newark:    { highs:[4,5,10,16,22,27,30,29,25,18,12,6],    lows:[-3,-3,1,7,13,18,21,20,16,9,4,-1],  rain:[10,9,11,11,11,10,9,9,9,9,9,10] },
  };
  const found = climates[key] || climates[Object.keys(climates).find(k => key.includes(k) || k.includes(key))];
  const m = (monthNum || 7) - 1;
  if (found) {
    const avgMax = found.highs[m], avgMin = found.lows[m], rainyDays = found.rain[m];
    return {
      city, month: monthNumToName(monthNum), source: "curated_climate_data",
      avg_high_celsius: avgMax, avg_low_celsius: avgMin,
      rainy_days: rainyDays, total_precipitation_mm: rainyDays * 4,
      condition: getWeatherCondition(avgMax, rainyDays),
      packing_tips: getPackingTips(avgMax, rainyDays),
      best_time_of_day: getBestTime(avgMax, rainyDays)
    };
  }
  // Generic tropical fallback
  return {
    city, month: monthNumToName(monthNum), source: "estimated",
    avg_high_celsius: 28, avg_low_celsius: 20, rainy_days: 8,
    total_precipitation_mm: 80, condition: "Warm & Pleasant",
    packing_tips: ["Light clothing", "Sunscreen", "Comfortable walking shoes"],
    best_time_of_day: "Flexible throughout the day"
  };
}

// ============================================================
//  HELPER FUNCTIONS
// ============================================================

function monthNameToNum(name) {
  const months = { january:1,february:2,march:3,april:4,may:5,june:6,
    july:7,august:8,september:9,october:10,november:11,december:12 };
  if (typeof name === "string") {
    const n = months[name.toLowerCase().trim()];
    if (n) return n;
    // Try 3-letter
    const short = { jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,oct:10,nov:11,dec:12 };
    return short[name.toLowerCase().slice(0,3)] || new Date().getMonth() + 1;
  }
  return new Date().getMonth() + 1;
}

function monthNumToName(n) {
  return ["January","February","March","April","May","June",
    "July","August","September","October","November","December"][n - 1];
}

function daysInMonth(m, y) {
  return new Date(y, m, 0).getDate();
}

function getWeatherCondition(avgMax, rainyDays) {
  if (rainyDays > 15) return "Very Rainy / Monsoon Season";
  if (rainyDays > 8) return "Rainy with occasional sunshine";
  if (avgMax > 35) return "Hot & Sunny";
  if (avgMax > 28) return "Warm & Pleasant";
  if (avgMax > 20) return "Mild & Comfortable";
  if (avgMax > 10) return "Cool — bring layers";
  return "Cold — warm clothes essential";
}

function getPackingTips(avgMax, rainyDays) {
  const tips = [];
  if (rainyDays > 8) tips.push("Pack a compact umbrella or rain jacket");
  if (avgMax > 30) tips.push("Light breathable clothing, sunscreen SPF50+");
  if (avgMax < 15) tips.push("Warm jacket and layering pieces");
  if (avgMax > 25 && rainyDays < 5) tips.push("Comfortable walking shoes, sunglasses");
  tips.push("Comfortable walking shoes are always essential");
  return tips;
}

function getBestTime(avgMax, rainyDays) {
  if (avgMax > 32) return "Early morning (7-10am) and late afternoon (4-7pm) to avoid peak heat";
  if (rainyDays > 12) return "Mornings tend to be drier — plan outdoor activities early";
  return "Flexible — weather is comfortable throughout the day";
}

function buildTimeSlots(attractions, weather) {
  const morning = [], afternoon = [], evening = [];

  attractions.forEach((a, i) => {
    if (i % 3 === 0) morning.push({ ...a, suggested_time: "9:00 AM" });
    else if (i % 3 === 1) afternoon.push({ ...a, suggested_time: "2:00 PM" });
    else evening.push({ ...a, suggested_time: "6:00 PM" });
  });

  // Avoid outdoor in peak heat
  if (weather && weather.avg_high_celsius > 32) {
    const outdoorMorning = morning.filter(a => a.outdoor);
    const indoorAfternoon = afternoon.filter(a => !a.outdoor);
    return { morning: outdoorMorning.length ? morning : afternoon, afternoon: indoorAfternoon.length ? afternoon : morning, evening };
  }

  return { morning, afternoon, evening };
}

function getDayTheme(attractions, day) {
  const types = attractions.map(a => a.type || "sightseeing");
  const common = types.sort((a,b) => types.filter(v=>v===a).length - types.filter(v=>v===b).length).pop();
  const themes = {
    food: "Culinary Exploration Day",
    temple: "Spiritual & Cultural Immersion",
    nature: "Nature & Outdoors",
    museum: "Arts & History",
    shopping: "Markets & Shopping",
    nightlife: "Evening Entertainment",
    sightseeing: `Day ${day} Highlights`
  };
  return themes[common] || `Day ${day} Exploration`;
}

function getDayTip(weather, day) {
  const tips = [
    "Start early to beat crowds at popular spots",
    "Keep your hotel address saved offline for navigation",
    "Try local street food for an authentic experience",
    "Carry a reusable water bottle — stay hydrated",
    "Download offline maps before heading out",
    "Check if sites require advance booking or have dress codes"
  ];
  return tips[day % tips.length];
}

function estimateBudget(attractions) {
  const base = attractions.reduce((sum, a) => sum + (a.avg_cost_usd || 15), 0);
  return Math.round(base + 20); // add food/transport
}

function getGeneralAdvice(city, weather, interests) {
  const advice = [
    `Get a local SIM card or eSIM on arrival for easy navigation`,
    `Learn a few basic phrases in the local language — it goes a long way`,
    `Keep digital copies of your passport and bookings`,
  ];
  if (weather && weather.rainy_days > 8) advice.push("Many museums and indoor attractions are great rainy day backups");
  if (interests && interests.toLowerCase().includes("food")) advice.push("Ask locals for restaurant recommendations — the best spots are rarely on tourist maps");
  return advice;
}

function generateGenericAttractions(city, category) {
  return [
    { name: `${city} Old Town`, type: category, rating: 4.3, duration_hours: 2, avg_cost_usd: 0, outdoor: true, description: "Historic center with local architecture and culture" },
    { name: `Central ${city} Market`, type: category, rating: 4.1, duration_hours: 1.5, avg_cost_usd: 10, outdoor: false, description: "Vibrant local market with food and crafts" },
    { name: `${city} Cultural Museum`, type: category, rating: 4.0, duration_hours: 2, avg_cost_usd: 12, outdoor: false, description: "Showcases the history and heritage of the region" }
  ];
}

// ============================================================
//  ATTRACTIONS DATABASE
// ============================================================

function getAttractionsDatabase() {
  return {
    "tokyo": {
      food: [
        { name: "Tsukiji Outer Market", type: "food", rating: 4.7, duration_hours: 2, avg_cost_usd: 20, outdoor: true, description: "World-famous seafood market with fresh sushi stalls and street food" },
        { name: "Shibuya Food & Ramen Alley", type: "food", rating: 4.5, duration_hours: 1.5, avg_cost_usd: 15, outdoor: false, description: "Narrow lanes packed with authentic ramen, izakayas, and yakitori spots" },
        { name: "Depachika at Isetan Shinjuku", type: "food", rating: 4.6, duration_hours: 1, avg_cost_usd: 25, outdoor: false, description: "Legendary basement food halls with everything from wagyu to matcha sweets" },
        { name: "Yanaka Ginza Shopping Street", type: "food", rating: 4.4, duration_hours: 1.5, avg_cost_usd: 12, outdoor: true, description: "Old Tokyo street with traditional snacks, tofu shops, and local vendors" },
        { name: "Harajuku Takeshita Street", type: "food", rating: 4.2, duration_hours: 1, avg_cost_usd: 10, outdoor: true, description: "Quirky crepes, bubble tea, and colorful street food in fashion district" }
      ],
      temples: [
        { name: "Senso-ji Temple, Asakusa", type: "temple", rating: 4.8, duration_hours: 2, avg_cost_usd: 0, outdoor: true, description: "Tokyo's oldest and most iconic Buddhist temple with massive Kaminarimon gate" },
        { name: "Meiji Jingu Shrine", type: "temple", rating: 4.7, duration_hours: 1.5, avg_cost_usd: 0, outdoor: true, description: "Serene Shinto shrine in forested grounds, dedicated to Emperor Meiji" },
        { name: "Zojo-ji Temple", type: "temple", rating: 4.5, duration_hours: 1, avg_cost_usd: 0, outdoor: true, description: "Historic Buddhist temple with stunning Tokyo Tower backdrop" },
        { name: "Nezu Shrine", type: "temple", rating: 4.6, duration_hours: 1.5, avg_cost_usd: 0, outdoor: true, description: "Beautiful lesser-known shrine famous for its rows of vermilion torii gates" },
        { name: "Yanaka Cemetery & Temple District", type: "temple", rating: 4.3, duration_hours: 2, avg_cost_usd: 0, outdoor: true, description: "Atmospheric old Tokyo neighborhood dotted with small temples and shrines" }
      ],
      nature: [
        { name: "Shinjuku Gyoen National Garden", type: "nature", rating: 4.7, duration_hours: 2, avg_cost_usd: 5, outdoor: true, description: "600+ cherry trees, French and English garden sections, perfect city escape" },
        { name: "Ueno Park", type: "nature", rating: 4.5, duration_hours: 2, avg_cost_usd: 0, outdoor: true, description: "Vast park with museums, temples, a zoo, and famous cherry blossom walks" },
        { name: "Yoyogi Park", type: "nature", rating: 4.4, duration_hours: 1.5, avg_cost_usd: 0, outdoor: true, description: "Popular park for picnics, street performers, and weekend market stalls" }
      ],
      culture: [
        { name: "teamLab Planets / Borderless", type: "museum", rating: 4.8, duration_hours: 2, avg_cost_usd: 35, outdoor: false, description: "Immersive digital art museum — one of the most Instagrammed spots in Japan" },
        { name: "Tokyo National Museum (Ueno)", type: "museum", rating: 4.6, duration_hours: 3, avg_cost_usd: 12, outdoor: false, description: "Japan's oldest and largest museum with priceless samurai armor and ceramics" },
        { name: "Mori Art Museum (Roppongi Hills)", type: "museum", rating: 4.5, duration_hours: 2, avg_cost_usd: 20, outdoor: false, description: "World-class contemporary art museum on the 53rd floor with city views" }
      ],
      general_tips: ["Get a Suica IC card for seamless train travel", "Book popular restaurants like teamLab weeks in advance", "Convenience stores (7-Eleven, Lawson) are surprisingly great for food"]
    },

    "paris": {
      food: [
        { name: "Marché d'Aligre", type: "food", rating: 4.6, duration_hours: 1.5, avg_cost_usd: 15, outdoor: true, description: "Lively neighborhood market with cheese, charcuterie, and wine at local prices" },
        { name: "Le Marais Food Walk", type: "food", rating: 4.7, duration_hours: 2, avg_cost_usd: 25, outdoor: true, description: "Historic district famous for falafels, Jewish deli, artisan bakeries, and cafés" },
        { name: "Montmartre Crêperies", type: "food", rating: 4.4, duration_hours: 1, avg_cost_usd: 12, outdoor: true, description: "Classic Parisian crêpes with Nutella, ham-cheese, or savory galettes" },
        { name: "Bistrot Paul Bert", type: "food", rating: 4.8, duration_hours: 2, avg_cost_usd: 55, outdoor: false, description: "Quintessential old-school Parisian bistro — steak frites and wine as god intended" }
      ],
      temples: [
        { name: "Notre-Dame Cathedral (under restoration)", type: "temple", rating: 4.8, duration_hours: 1.5, avg_cost_usd: 0, outdoor: true, description: "Iconic Gothic cathedral — exterior viewing and surroundings still magnificent" },
        { name: "Sacré-Cœur Basilica, Montmartre", type: "temple", rating: 4.7, duration_hours: 1.5, avg_cost_usd: 0, outdoor: true, description: "White domed basilica perched on a hill with panoramic Paris views" },
        { name: "Sainte-Chapelle", type: "temple", rating: 4.8, duration_hours: 1, avg_cost_usd: 13, outdoor: false, description: "Breathtaking Gothic chapel with Europe's finest collection of stained glass" },
        { name: "Saint-Germain-des-Prés Church", type: "temple", rating: 4.5, duration_hours: 1, avg_cost_usd: 0, outdoor: false, description: "Oldest church in Paris, in the heart of the intellectual Left Bank" }
      ],
      culture: [
        { name: "The Louvre Museum", type: "museum", rating: 4.8, duration_hours: 4, avg_cost_usd: 22, outdoor: false, description: "World's largest art museum — Mona Lisa, Venus de Milo, and 35,000+ works" },
        { name: "Musée d'Orsay", type: "museum", rating: 4.8, duration_hours: 3, avg_cost_usd: 16, outdoor: false, description: "Impressionist masterpieces — Monet, Renoir, Van Gogh in a stunning former station" },
        { name: "Centre Pompidou", type: "museum", rating: 4.5, duration_hours: 2, avg_cost_usd: 15, outdoor: false, description: "Modern and contemporary art with the famous inside-out architecture" }
      ],
      general_tips: ["Museum passes save money if visiting multiple sites", "Lunch menus (formule) offer the best value at restaurants", "Metro is efficient — get a carnet of 10 tickets"]
    },

    "bali": {
      food: [
        { name: "Seminyak Food Trail", type: "food", rating: 4.5, duration_hours: 2, avg_cost_usd: 20, outdoor: true, description: "Trendy strip of beachside restaurants, warungs, and international cafés" },
        { name: "Ubud Market & Local Warungs", type: "food", rating: 4.6, duration_hours: 2, avg_cost_usd: 8, outdoor: true, description: "Cheap local eateries serving nasi goreng, satay, and fresh coconuts" },
        { name: "Jimbaran Seafood Grills", type: "food", rating: 4.7, duration_hours: 2.5, avg_cost_usd: 35, outdoor: true, description: "Feet-in-the-sand grilled fish and prawns right on Jimbaran Beach at sunset" },
        { name: "Canggu Café Scene", type: "food", rating: 4.4, duration_hours: 1.5, avg_cost_usd: 15, outdoor: true, description: "Hip cafés with smoothie bowls, cold brew, and digital nomad vibes" }
      ],
      temples: [
        { name: "Tanah Lot Temple", type: "temple", rating: 4.8, duration_hours: 2, avg_cost_usd: 4, outdoor: true, description: "Iconic sea temple perched on a rock — most photographed in Bali, magical at sunset" },
        { name: "Uluwatu Temple", type: "temple", rating: 4.7, duration_hours: 2, avg_cost_usd: 4, outdoor: true, description: "Cliff-top temple 70m above the ocean with famous Kecak fire dance at dusk" },
        { name: "Besakih Mother Temple", type: "temple", rating: 4.6, duration_hours: 3, avg_cost_usd: 15, outdoor: true, description: "Largest and most sacred temple complex in Bali, on the slopes of Mount Agung" },
        { name: "Tirta Empul Holy Spring Temple", type: "temple", rating: 4.6, duration_hours: 2, avg_cost_usd: 4, outdoor: true, description: "Sacred temple with purification pools where Balinese Hindus perform ritual bathing" },
        { name: "Pura Lempuyang Gates of Heaven", type: "temple", rating: 4.7, duration_hours: 3, avg_cost_usd: 5, outdoor: true, description: "Famous split gate with Mount Agung framed between the doors — bucket list shot" }
      ],
      nature: [
        { name: "Tegallalang Rice Terraces", type: "nature", rating: 4.7, duration_hours: 2, avg_cost_usd: 3, outdoor: true, description: "UNESCO-listed emerald green terraced rice fields — most beautiful at golden hour" },
        { name: "Mount Batur Sunrise Trek", type: "nature", rating: 4.8, duration_hours: 5, avg_cost_usd: 40, outdoor: true, description: "Pre-dawn hike to active volcano summit for stunning sunrise over the caldera lake" },
        { name: "Ubud Monkey Forest", type: "nature", rating: 4.5, duration_hours: 2, avg_cost_usd: 5, outdoor: true, description: "Sacred forest sanctuary home to 700+ Balinese long-tailed macaques" }
      ],
      general_tips: ["Rent a scooter to explore freely — traffic can be heavy", "Dress modestly at temples — sarongs provided or for sale at entrance", "Book sunset spots like Uluwatu Kecak dance in advance"]
    },

    "new york": {
      food: [
        { name: "Chelsea Market", type: "food", rating: 4.7, duration_hours: 2, avg_cost_usd: 20, outdoor: false, description: "Iconic food hall in a converted factory — lobster rolls, tacos, artisan breads" },
        { name: "Katz's Delicatessen", type: "food", rating: 4.6, duration_hours: 1, avg_cost_usd: 25, outdoor: false, description: "NYC legend since 1888 — pastrami sandwiches as big as your head" },
        { name: "Smorgasburg Brooklyn", type: "food", rating: 4.6, duration_hours: 2, avg_cost_usd: 25, outdoor: true, description: "Massive outdoor food market with 100 vendors and Manhattan skyline views (weekends)" },
        { name: "Little Italy & Chinatown Walk", type: "food", rating: 4.5, duration_hours: 2.5, avg_cost_usd: 20, outdoor: true, description: "Cannolis, dim sum, hand-pulled noodles, and pizza in neighboring historic enclaves" }
      ],
      culture: [
        { name: "Metropolitan Museum of Art", type: "museum", rating: 4.8, duration_hours: 4, avg_cost_usd: 30, outdoor: false, description: "One of the world's great art museums — 5,000 years of human creativity" },
        { name: "MoMA (Museum of Modern Art)", type: "museum", rating: 4.7, duration_hours: 3, avg_cost_usd: 30, outdoor: false, description: "Definitive modern art collection — Warhol, Pollock, Picasso, Frida Kahlo" },
        { name: "The High Line", type: "museum", rating: 4.7, duration_hours: 2, avg_cost_usd: 0, outdoor: true, description: "Elevated park on a former railway track through West Chelsea — art, gardens, views" }
      ],
      nature: [
        { name: "Central Park", type: "nature", rating: 4.8, duration_hours: 3, avg_cost_usd: 0, outdoor: true, description: "843 acres of green in Manhattan — bike, row a boat, visit Strawberry Fields" },
        { name: "Brooklyn Bridge Park", type: "nature", rating: 4.6, duration_hours: 2, avg_cost_usd: 0, outdoor: true, description: "Waterfront park along the East River with jaw-dropping Manhattan skyline views" }
      ],
      general_tips: ["Get an unlimited MetroCard for subway travel", "Most world-class museums suggest a donation rather than fixed entry", "Book Broadway tickets via TKTS booth for same-day discounts"]
    },

    "barcelona": {
      food: [
        { name: "La Boqueria Market", type: "food", rating: 4.7, duration_hours: 1.5, avg_cost_usd: 20, outdoor: false, description: "Legendary covered market on Las Ramblas — jamón, olives, fresh juice, and pintxos" },
        { name: "El Born Tapas Circuit", type: "food", rating: 4.7, duration_hours: 3, avg_cost_usd: 30, outdoor: true, description: "Crawl through tapas bars in the trendiest neighbourhood — patatas bravas, croquetas" },
        { name: "Barceloneta Beach Seafood", type: "food", rating: 4.5, duration_hours: 2, avg_cost_usd: 40, outdoor: true, description: "Paella and fideuà at beachside chiringuitos after a morning swim" }
      ],
      temples: [
        { name: "Sagrada Família Basilica", type: "temple", rating: 4.9, duration_hours: 2.5, avg_cost_usd: 35, outdoor: false, description: "Gaudí's unfinished masterpiece — the most visited monument in Spain. Book ahead!" },
        { name: "Santa Maria del Mar", type: "temple", rating: 4.7, duration_hours: 1, avg_cost_usd: 5, outdoor: false, description: "Stunning 14th-century Gothic church in El Born, built by the people of Barcelona" },
        { name: "Montserrat Monastery", type: "temple", rating: 4.8, duration_hours: 4, avg_cost_usd: 20, outdoor: true, description: "Mountain monastery 1 hour from Barcelona — dramatic scenery and the Black Madonna" }
      ],
      culture: [
        { name: "Park Güell", type: "museum", rating: 4.6, duration_hours: 2, avg_cost_usd: 15, outdoor: true, description: "Gaudí's mosaic wonderland — colourful terraces, dragon stairway, forest of columns" },
        { name: "Picasso Museum", type: "museum", rating: 4.6, duration_hours: 2, avg_cost_usd: 14, outdoor: false, description: "One of the most important collections of Picasso's work in the world" }
      ],
      general_tips: ["Book Sagrada Família tickets 2+ weeks in advance — they sell out", "Lunch is the main meal — many restaurants offer set menus for €12-15", "La Rambla is touristy; explore side streets for authentic Barcelona"]
    },

    "dubai": {
      food: [
        { name: "Al Fahidi Spice & Gold Souk", type: "food", rating: 4.5, duration_hours: 2, avg_cost_usd: 10, outdoor: true, description: "Traditional markets for spices, saffron, dried fruits, and glittering gold jewellery" },
        { name: "Dubai Food Festival Spots", type: "food", rating: 4.6, duration_hours: 2, avg_cost_usd: 25, outdoor: false, description: "Street food village and pop-ups across the city — Arabic, Persian, and global bites" },
        { name: "Ravi Restaurant (Satwa)", type: "food", rating: 4.7, duration_hours: 1, avg_cost_usd: 8, outdoor: false, description: "Legendary Pakistani restaurant — biryani and curry loved by locals for 40 years" },
        { name: "La Mer Beachfront Dining", type: "food", rating: 4.5, duration_hours: 2, avg_cost_usd: 30, outdoor: true, description: "Trendy beachside precinct with seafood, burgers, and sunset views" }
      ],
      temples: [
        { name: "Jumeirah Mosque", type: "temple", rating: 4.8, duration_hours: 1.5, avg_cost_usd: 20, outdoor: false, description: "Most beautiful mosque in Dubai — open to non-Muslim visitors with guided tours" },
        { name: "Al Farooq Omar Bin Al Khattab Mosque", type: "temple", rating: 4.7, duration_hours: 1.5, avg_cost_usd: 0, outdoor: false, description: "Stunning blue-domed mosque inspired by Istanbul's Blue Mosque" },
        { name: "Hindu Temple (Bur Dubai)", type: "temple", rating: 4.5, duration_hours: 1, avg_cost_usd: 0, outdoor: false, description: "One of Dubai's few Hindu temples — colourful Shiva and Krishna shrines in historic area" }
      ],
      nature: [
        { name: "Dubai Desert Safari (Evening)", type: "nature", rating: 4.8, duration_hours: 6, avg_cost_usd: 60, outdoor: true, description: "Dune bashing, camel riding, sandboarding, and Bedouin camp dinner under the stars" },
        { name: "Ras Al Khor Wildlife Sanctuary", type: "nature", rating: 4.6, duration_hours: 2, avg_cost_usd: 0, outdoor: true, description: "Flamingo flocks in a city wetland reserve — surreal skyline backdrop" }
      ],
      general_tips: ["Dress modestly in public areas and always at religious sites", "Dubai Metro covers most major attractions efficiently", "Book desert safaris through reputable operators only"]
    }
  };
}

// Export tools for use in popup.js
window.TRAVEL_TOOLS = {
  get_weather_forecast,
  search_attractions,
  build_day_plan
};
