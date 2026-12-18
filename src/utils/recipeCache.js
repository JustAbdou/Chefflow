import AsyncStorage from '@react-native-async-storage/async-storage';
import { getDocs } from 'firebase/firestore';
import { getRestaurantSubCollection } from './firestoreHelpers';
import { fetchActiveCategories, fetchArchivedCategories } from './categoryHelpers';

const CACHE_KEY_PREFIX = 'RECIPES_CACHE';
const CACHE_TIMESTAMP_PREFIX = 'RECIPES_CACHE_TIMESTAMP';
const LIST_CACHE_PREFIX = 'RECIPE_LIST_CACHE_V2';
const LIST_SORT_VERSION = 2;
const RECENT_LOCAL_WRITE_MS = 2 * 60 * 1000;
const CACHE_EXPIRY = 24 * 60 * 60 * 1000; // 24 hours
const PLACEHOLDER_RECIPE_IMAGE = "https://placehold.co/200x200?text=No+Image";

// In-memory cache per restaurant
const cachedDataByRestaurant = {};

// Helper to get cache key for a restaurant
const getCacheKey = (restaurantId) => `${CACHE_KEY_PREFIX}_${restaurantId}`;
const getTimestampKey = (restaurantId) => `${CACHE_TIMESTAMP_PREFIX}_${restaurantId}`;

// Get cached data for a specific restaurant
const getCachedDataForRestaurant = (restaurantId) => {
  if (!cachedDataByRestaurant[restaurantId]) {
    cachedDataByRestaurant[restaurantId] = {
      categories: [],
      recipesByCategory: {},
      lastUpdated: null,
      stats: { isValid: false, totalRecipes: 0, lastUpdated: null }
    };
  }
  return cachedDataByRestaurant[restaurantId];
};

export const loadRecipeCache = async (restaurantId) => {
  if (!restaurantId) {
    console.warn('loadRecipeCache called without restaurantId');
    return false;
  }

  try {
    const cacheKey = getCacheKey(restaurantId);
    const cached = await AsyncStorage.getItem(cacheKey);
    if (cached) {
      const parsed = JSON.parse(cached);
      cachedDataByRestaurant[restaurantId] = parsed;
      console.log(`📱 Recipe cache loaded from storage for restaurant: ${restaurantId}`);
      return true;
    }
  } catch (error) {
    console.warn('Failed to load recipe cache:', error);
  }
  return false;
};

export const saveRecipeCache = async (restaurantId, data) => {
  if (!restaurantId) {
    console.warn('saveRecipeCache called without restaurantId');
    return;
  }

  try {
    const cacheKey = getCacheKey(restaurantId);
    const timestampKey = getTimestampKey(restaurantId);
    const cacheData = { ...data, lastUpdated: Date.now() };
    
    cachedDataByRestaurant[restaurantId] = cacheData;
    await AsyncStorage.setItem(cacheKey, JSON.stringify(cacheData));
    await AsyncStorage.setItem(timestampKey, Date.now().toString());
    console.log(`💾 Recipe cache saved to storage for restaurant: ${restaurantId}`);
  } catch (error) {
    console.warn('Failed to save recipe cache:', error);
  }
};

export const getCachedRecipes = (restaurantId) => {
  if (!restaurantId) {
    console.warn('getCachedRecipes called without restaurantId');
    return {
      categories: [],
      recipesByCategory: {},
      stats: { isValid: false, totalRecipes: 0, lastUpdated: null }
    };
  }

  const cachedData = getCachedDataForRestaurant(restaurantId);
  return {
    categories: cachedData.categories || [],
    recipesByCategory: cachedData.recipesByCategory || {},
    stats: {
      isValid: cachedData.lastUpdated && (Date.now() - cachedData.lastUpdated) < CACHE_EXPIRY,
      totalRecipes: cachedData.recipesByCategory?.['All Recipes']?.length || 0,
      lastUpdated: cachedData.lastUpdated
    }
  };
};

export const getRecipeCacheStats = (restaurantId) => {
  if (!restaurantId) {
    return {
      isValid: false,
      totalRecipes: 0,
      lastUpdated: null
    };
  }

  const cachedData = getCachedDataForRestaurant(restaurantId);
  return {
    isValid: cachedData.lastUpdated && (Date.now() - cachedData.lastUpdated) < CACHE_EXPIRY,
    totalRecipes: cachedData.recipesByCategory?.['All Recipes']?.length || 0,
    lastUpdated: cachedData.lastUpdated
  };
};

export const fetchAndCacheRecipes = async (restaurantId, forceRefresh = false, includeArchived = false) => {
  if (!restaurantId) {
    throw new Error('restaurantId is required for fetchAndCacheRecipes');
  }

  const cachedData = getCachedDataForRestaurant(restaurantId);

  // Check if we have valid cached data and don't need to refresh
  if (!forceRefresh && cachedData.lastUpdated && (Date.now() - cachedData.lastUpdated) < CACHE_EXPIRY) {
    console.log(`🔄 Using cached recipe data (still valid) for restaurant: ${restaurantId}`);
    return {
      categories: cachedData.categories,
      recipesByCategory: cachedData.recipesByCategory,
      fromCache: true
    };
  }

  try {
    console.log(`🌐 Fetching fresh recipe data from Firestore for restaurant: ${restaurantId}...`);

    // Fetch active and archived categories separately
    const activeCategories = await fetchActiveCategories(restaurantId);
    const archivedCategories = includeArchived ? await fetchArchivedCategories(restaurantId) : [];

    // Combine all categories for fetching recipes
    const allCategories = [...activeCategories, ...archivedCategories];
    const recipesByCategory = { "All Recipes": [] };

    // Process each category
    for (const categoryInfo of allCategories) {
      const categoryName = categoryInfo.name;
      const isCategoryArchived = categoryInfo.archived === true;

      try {
        // Fetch recipes from: restaurants/{restaurantId}/recipes/categories/{categoryName}/
        const categoryCollectionRef = getRestaurantSubCollection(
          restaurantId,
          "recipes",
          "categories",
          categoryName
        );
        const categoryRecipesSnapshot = await getDocs(categoryCollectionRef);

        const categoryRecipes = [];
        categoryRecipesSnapshot.forEach(recipeDoc => {
          const recipeData = recipeDoc.data();
          const recipeArchived = recipeData.archived === true;

          // Only include active recipes unless includeArchived is true
          if (!includeArchived && (recipeArchived || isCategoryArchived)) {
            return; // Skip archived recipes/categories
          }

          const recipe = {
            id: recipeDoc.id,
            category: categoryName,
            ...recipeData
          };

          categoryRecipes.push(recipe);

          // Add to "All Recipes" only if not archived (or if we're including archived)
          if (!recipeArchived && !isCategoryArchived) {
            recipesByCategory["All Recipes"].push(recipe);
          }
        });

        // Only add category if it has recipes
        if (categoryRecipes.length > 0) {
          recipesByCategory[categoryName] = categoryRecipes;
        }

        console.log(`📝 Loaded ${categoryRecipes.length} recipes from category: ${categoryName}`);
      } catch (error) {
        console.warn(`Failed to fetch recipes for category ${categoryName}:`, error);
      }
    }

    // Save to cache
    const result = {
      categories: activeCategories, // Only cache active categories
      recipesByCategory
    };
    await saveRecipeCache(restaurantId, result);

    console.log(`✅ Fetched and cached ${activeCategories.length} categories with ${recipesByCategory["All Recipes"].length} total recipes for restaurant: ${restaurantId}`);

    return { ...result, fromCache: false };
  } catch (error) {
    console.error(`❌ Error fetching recipes for restaurant ${restaurantId}:`, error);

    // Return cached data if available
    if (cachedData.categories?.length > 0) {
      console.log('🔄 Returning stale cached data due to fetch error');
      return {
        categories: cachedData.categories,
        recipesByCategory: cachedData.recipesByCategory,
        fromCache: true
      };
    }

    throw error;
  }
};

export const searchCachedRecipes = (restaurantId, searchTerm = '', selectedCategory = 'All Recipes') => {
  if (!restaurantId) {
    console.warn('searchCachedRecipes called without restaurantId');
    return [];
  }

  const cachedData = getCachedDataForRestaurant(restaurantId);
  const recipes = cachedData.recipesByCategory?.[selectedCategory] || [];
  
  if (!searchTerm.trim()) {
    return recipes;
  }
  
  const term = searchTerm.toLowerCase().trim();
  
  return recipes.filter(recipe => {
    const name = recipe["recipe name"] || recipe.name || recipe.title || recipe.recipeName || '';
    const category = recipe.category || '';
    const ingredients = recipe.ingredients || [];
    
    // Search in recipe name
    if (name.toLowerCase().includes(term)) return true;
    
    // Search in category
    if (category.toLowerCase().includes(term)) return true;
    
    // Search in ingredients
    if (Array.isArray(ingredients)) {
      return ingredients.some(ingredient => 
        typeof ingredient === 'string' && ingredient.toLowerCase().includes(term)
      );
    }
    
    return false;
  });
};

export const clearRecipeCache = async (restaurantId = null) => {
  try {
    if (restaurantId) {
      // Clear cache for specific restaurant
      const cacheKey = getCacheKey(restaurantId);
      const timestampKey = getTimestampKey(restaurantId);
      await AsyncStorage.removeItem(cacheKey);
      await AsyncStorage.removeItem(timestampKey);
      await AsyncStorage.removeItem(listCacheKey(restaurantId));
      delete cachedDataByRestaurant[restaurantId];
      delete listCacheByRestaurant[restaurantId];
      console.log(`🗑️ Recipe cache cleared for restaurant: ${restaurantId}`);
    } else {
      // Clear all restaurant caches
      const keys = await AsyncStorage.getAllKeys();
      const cacheKeys = keys.filter(key => 
        key.startsWith(CACHE_KEY_PREFIX) ||
        key.startsWith(CACHE_TIMESTAMP_PREFIX) ||
        key.startsWith(LIST_CACHE_PREFIX)
      );
      await AsyncStorage.multiRemove(cacheKeys);
      Object.keys(cachedDataByRestaurant).forEach(key => {
        delete cachedDataByRestaurant[key];
      });
      Object.keys(listCacheByRestaurant).forEach(key => {
        delete listCacheByRestaurant[key];
      });
      console.log('🗑️ All recipe caches cleared');
    }
  } catch (error) {
    console.warn('Failed to clear recipe cache:', error);
  }
};

const listCacheByRestaurant = {};
const listCacheLoads = {};
const removedRecipeIds = {};

const listCacheKey = (restaurantId) => `${LIST_CACHE_PREFIX}_${restaurantId}`;

const emptyListCache = () => ({
  categories: [],
  items: [],
  complete: false,
  savedAt: 0,
  loaded: false,
});

function timestampMillis(value) {
  if (!value) return 0;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const numeric = Number(value);
    if (value.trim() !== "" && Number.isFinite(numeric) && numeric > 0) return numeric;
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  if (typeof value.toMillis === "function") return value.toMillis();
  if (typeof value.seconds === "number") return value.seconds * 1000 + Math.floor((value.nanoseconds || 0) / 1e6);
  if (typeof value._seconds === "number") return value._seconds * 1000;
  if (value instanceof Date) return value.getTime();
  return 0;
}

export function recipeThumb(data) {
  if (!data) return PLACEHOLDER_RECIPE_IMAGE;
  if (data.thumbs) {
    const thumbs = Array.isArray(data.thumbs) ? data.thumbs : [data.thumbs];
    if (thumbs[0]) return thumbs[0];
  }
  if (data.thumb) return data.thumb;
  if (Array.isArray(data.image) && data.image[0]) return data.image[0];
  return data.image || PLACEHOLDER_RECIPE_IMAGE;
}

function searchBlob(value) {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(searchBlob).join(" ");
  if (typeof value === "object") return Object.values(value).map(searchBlob).join(" ");
  return String(value);
}

export function summarizeRecipe(id, data, categoryName) {
  const name = data?.["recipe name"] || data?.name || data?.title || data?.recipeName || "Untitled Recipe";
  return {
    id,
    name,
    category: categoryName,
    thumb: recipeThumb(data),
    archived: data?.archived === true,
    createdAt: timestampMillis(data?.createdAt),
    updatedAt: timestampMillis(data?.updatedAt) || timestampMillis(data?.createdAt),
    searchText: [
      name,
      searchBlob(data?.ingredients),
      searchBlob(data?.description),
      searchBlob(data?.notes),
      searchBlob(data?.instructions),
      categoryName || "",
    ].join(" ").toLowerCase(),
  };
}

export async function loadRecipeListCache(restaurantId) {
  if (!restaurantId) return emptyListCache();
  if (listCacheByRestaurant[restaurantId]?.loaded) {
    return listCacheByRestaurant[restaurantId];
  }
  if (!listCacheLoads[restaurantId]) {
    listCacheLoads[restaurantId] = (async () => {
      try {
        const raw = await AsyncStorage.getItem(listCacheKey(restaurantId));
        if (listCacheByRestaurant[restaurantId]?.loaded) {
          return listCacheByRestaurant[restaurantId];
        }
        if (!raw) {
          listCacheByRestaurant[restaurantId] = { ...emptyListCache(), loaded: true };
          return listCacheByRestaurant[restaurantId];
        }
        const parsed = JSON.parse(raw);
        const items = Array.isArray(parsed.items) ? parsed.items : [];
        const hasCreationDates = items.every((item) => typeof item.createdAt === "number");
        listCacheByRestaurant[restaurantId] = {
          categories: Array.isArray(parsed.categories) ? parsed.categories : [],
          items,
          complete: parsed.complete === true && parsed.sortVersion === LIST_SORT_VERSION && hasCreationDates,
          savedAt: parsed.savedAt || 0,
          loaded: true,
        };
        return listCacheByRestaurant[restaurantId];
      } catch (error) {
        console.warn("Failed to load recipe list cache:", error);
        listCacheByRestaurant[restaurantId] = { ...emptyListCache(), loaded: true };
        return listCacheByRestaurant[restaurantId];
      } finally {
        delete listCacheLoads[restaurantId];
      }
    })();
  }
  return listCacheLoads[restaurantId];
}

export function getRecipeListCache(restaurantId) {
  if (!restaurantId) return emptyListCache();
  return listCacheByRestaurant[restaurantId] || emptyListCache();
}

export async function saveRecipeListCache(restaurantId, data) {
  if (!restaurantId) return;
  const next = {
    categories: data.categories || [],
    items: data.items || [],
    complete: data.complete === true,
    sortVersion: LIST_SORT_VERSION,
    savedAt: data.savedAt || Date.now(),
    loaded: true,
  };
  listCacheByRestaurant[restaurantId] = next;
  try {
    await AsyncStorage.setItem(listCacheKey(restaurantId), JSON.stringify({
      categories: next.categories,
      items: next.items,
      complete: next.complete,
      sortVersion: LIST_SORT_VERSION,
      savedAt: next.savedAt,
    }));
  } catch (error) {
    console.warn("Failed to save recipe list cache:", error);
  }
}

export async function upsertRecipeListItems(restaurantId, summaries) {
  if (!restaurantId || !summaries?.length) return;
  await loadRecipeListCache(restaurantId);
  const current = listCacheByRestaurant[restaurantId] || { ...emptyListCache(), loaded: true };
  const merged = new Map((current.items || []).map((item) => [`${item.category}:${item.id}`, item]));
  summaries.forEach((summary) => {
    if (!summary?.id) return;
    const removedAt = removedRecipeIds[restaurantId]?.get(summary.id) || 0;
    if (removedAt && summary.updatedAt <= removedAt) return;
    const key = `${summary.category}:${summary.id}`;
    const previous = merged.get(key);
    merged.set(key, {
      ...summary,
      createdAt: summary.createdAt || previous?.createdAt || 0,
    });
  });
  await saveRecipeListCache(restaurantId, {
    ...current,
    items: Array.from(merged.values()),
  });
}

export async function removeRecipeListItem(restaurantId, recipeId) {
  if (!restaurantId || !recipeId) return;
  if (!removedRecipeIds[restaurantId]) removedRecipeIds[restaurantId] = new Map();
  removedRecipeIds[restaurantId].set(recipeId, Date.now());
  await loadRecipeListCache(restaurantId);
  const current = listCacheByRestaurant[restaurantId];
  if (!current?.items?.length) return;
  await saveRecipeListCache(restaurantId, {
    ...current,
    items: current.items.filter((item) => item.id !== recipeId),
  });
}

export async function patchRecipeListItem(restaurantId, recipeId, patch) {
  if (!restaurantId || !recipeId) return;
  await loadRecipeListCache(restaurantId);
  const current = listCacheByRestaurant[restaurantId];
  if (!current?.items?.length) return;
  let changed = false;
  const items = current.items.map((item) => {
    if (item.id !== recipeId) return item;
    changed = true;
    return { ...item, ...patch, updatedAt: patch.updatedAt || Date.now() };
  });
  if (!changed) return;
  await saveRecipeListCache(restaurantId, { ...current, items });
}

export function mergeCategorySummaries(existingItems, summaries, categoryName, readStartedAt, restaurantId) {
  const removed = removedRecipeIds[restaurantId] || null;
  const existingForCategory = new Map();
  (existingItems || []).forEach((item) => {
    if (!item || item.category !== categoryName) return;
    const previous = existingForCategory.get(item.id);
    if (!previous || (item.updatedAt || 0) > (previous.updatedAt || 0)) {
      existingForCategory.set(item.id, item);
    }
  });

  const incomingIds = new Set();
  const merged = [];
  summaries.forEach((summary) => {
    incomingIds.add(summary.id);
    const existing = existingForCategory.get(summary.id);
    const recentLocal = existing
      && (existing.updatedAt || 0) > readStartedAt - RECENT_LOCAL_WRITE_MS
      && (existing.updatedAt || 0) >= (summary.updatedAt || 0);
    if (recentLocal) {
      merged.push({
        ...summary,
        ...existing,
        createdAt: existing.createdAt || summary.createdAt || 0,
      });
      return;
    }
    merged.push(
      summary.createdAt || !existing?.createdAt
        ? summary
        : { ...summary, createdAt: existing.createdAt }
    );
  });

  existingForCategory.forEach((item) => {
    if (!incomingIds.has(item.id) && (item.updatedAt || 0) > readStartedAt - RECENT_LOCAL_WRITE_MS) {
      merged.push(item);
    }
  });

  const rest = [];
  const seen = new Set();
  (existingItems || []).forEach((item) => {
    if (!item || item.category === categoryName) return;
    const key = `${item.category}:${item.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    rest.push(item);
  });

  return rest.concat(merged).filter((item) => {
    const removedAt = removed?.get(item.id) || 0;
    return !(removedAt && item.updatedAt <= removedAt);
  });
}