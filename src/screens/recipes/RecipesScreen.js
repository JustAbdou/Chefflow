"use client"
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, ActivityIndicator, TextInput, RefreshControl, FlatList } from "react-native"
import { SafeAreaView } from "react-native-safe-area-context"
import { Image } from "expo-image"
import { Colors } from "../../constants/Colors"
import { Typography } from "../../constants/Typography"
import { Spacing } from "../../constants/Spacing"
import { getAndroidTitleMargin } from "../../utils/responsive"
import useNavigationBar from "../../hooks/useNavigationBar"
import { getDoc, getDocs, onSnapshot, query, where, orderBy, limit, startAfter, documentId, Timestamp } from "firebase/firestore"
import React, { useEffect, useState, useRef, useMemo, useCallback } from "react"
import { useRestaurant } from "../../contexts/RestaurantContext"
import { getRestaurantDoc, getRestaurantSubCollection } from "../../utils/firestoreHelpers"
import { parseCategoriesDocument } from "../../utils/categoryHelpers"
import { useNavigation, useFocusEffect, useIsFocused } from "@react-navigation/native"
import { Ionicons } from "@expo/vector-icons"
import {
  loadRecipeListCache,
  getRecipeListCache,
  saveRecipeListCache,
  summarizeRecipe,
  mergeCategorySummaries,
} from "../../utils/recipeCache"
import { getNetworkStatus } from "../../utils/networkMonitor"

const PAGE_SIZE = 30
const CATEGORY_PAGE = 60
const INDEX_CONCURRENCY = 3
const DELTA_OVERLAP_MS = 2 * 60 * 1000

function byCreated(a, b) {
  return (b.createdAt || 0) - (a.createdAt || 0) || (a.name || "").localeCompare(b.name || "")
}

async function mapPool(list, concurrency, worker) {
  const queue = [...list]
  if (queue.length === 0) return
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length > 0) {
      const next = queue.shift()
      await worker(next)
    }
  })
  await Promise.all(workers)
}

async function readCategorySummaries(restaurantId, categoryName, isStale, onUpdate) {
  const categoryRef = getRestaurantSubCollection(restaurantId, "recipes", "categories", categoryName)
  const collected = []
  let cursor = null
  let publishedPartial = false

  while (!isStale()) {
    const constraints = [orderBy(documentId()), limit(CATEGORY_PAGE)]
    if (cursor) constraints.push(startAfter(cursor))
    const snap = await getDocs(query(categoryRef, ...constraints))
    if (isStale()) return

    snap.docs.forEach((docSnap) => {
      const data = docSnap.data()
      if (data.restaurantId && data.restaurantId !== restaurantId) return
      collected.push(summarizeRecipe(docSnap.id, data, categoryName))
    })

    const done = snap.size < CATEGORY_PAGE
    if (!publishedPartial || done) {
      onUpdate(collected.slice(), done)
      publishedPartial = true
    }
    if (done) break
    cursor = snap.docs[snap.docs.length - 1]
  }
}

async function readCategoryChanges(restaurantId, categoryName, sinceMillis) {
  const categoryRef = getRestaurantSubCollection(restaurantId, "recipes", "categories", categoryName)
  const since = Timestamp.fromMillis(Math.max(0, sinceMillis))
  const collected = new Map()
  const reads = [
    query(categoryRef, where("createdAt", ">", since)),
    query(categoryRef, where("updatedAt", ">", since)),
  ]

  for (const categoryQuery of reads) {
    try {
      const snap = await getDocs(categoryQuery)
      snap.docs.forEach((docSnap) => {
        const data = docSnap.data()
        if (data.restaurantId && data.restaurantId !== restaurantId) return
        collected.set(docSnap.id, summarizeRecipe(docSnap.id, data, categoryName))
      })
    } catch (error) {
      console.warn(`Recipe change query failed for ${categoryName}:`, error?.message || error)
    }
  }

  return Array.from(collected.values())
}

const headerBridge = {
  subtitle: "Loading...",
  activeTab: "active",
  onTabChange: () => {},
  search: "",
  onSearch: () => {},
  categories: [],
  selectedCategory: "All Recipes",
  onSelectCategory: () => {},
}

function StableRecipeHeader() {
  return <RecipeLibraryHeader {...headerBridge} />
}

function RecipeLibraryHeader({
  subtitle,
  activeTab,
  onTabChange,
  search,
  onSearch,
  categories,
  selectedCategory,
  onSelectCategory,
}) {
  return (
    <>
      <View style={styles.header}>
        <Text style={styles.title}>Recipe Library</Text>
        <View style={styles.subtitleContainer}>
          <Text style={styles.subtitle}>{subtitle}</Text>
        </View>
      </View>

      <View style={styles.tabsContainer}>
        <TouchableOpacity
          style={[styles.tab, activeTab === "active" && styles.activeTab]}
          onPress={() => onTabChange("active")}
          activeOpacity={0.7}
        >
          <Ionicons
            name="restaurant-outline"
            size={18}
            color={activeTab === "active" ? Colors.background : Colors.textSecondary}
            style={styles.tabIcon}
          />
          <Text style={[styles.tabText, activeTab === "active" && styles.activeTabText]}>
            Active
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.tab, activeTab === "archived" && styles.activeTab]}
          onPress={() => onTabChange("archived")}
          activeOpacity={0.7}
        >
          <Ionicons
            name="archive-outline"
            size={18}
            color={activeTab === "archived" ? Colors.background : Colors.textSecondary}
            style={styles.tabIcon}
          />
          <Text style={[styles.tabText, activeTab === "archived" && styles.activeTabText]}>
            Archived
          </Text>
        </TouchableOpacity>
      </View>

      <View style={styles.searchContainer}>
        <View style={styles.searchBar}>
          <Ionicons name="search" size={20} color={Colors.gray400} style={styles.searchIcon} />
          <TextInput
            style={styles.searchInput}
            placeholder="Search recipes..."
            placeholderTextColor={Colors.gray400}
            value={search}
            onChangeText={onSearch}
            autoCorrect={false}
            autoCapitalize="none"
          />
          {search.length > 0 && (
            <TouchableOpacity onPress={() => onSearch("")} style={styles.clearButton}>
              <Ionicons name="close-circle" size={20} color={Colors.gray400} />
            </TouchableOpacity>
          )}
        </View>
      </View>

      <View style={styles.categoriesContainer}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.categoriesScroll} nestedScrollEnabled>
          <TouchableOpacity
            key="all"
            style={[
              styles.categoryChip,
              selectedCategory === "All Recipes" && styles.activeCategoryChip,
            ]}
            activeOpacity={0.7}
            onPress={() => onSelectCategory("All Recipes")}
          >
            <Text
              style={[
                styles.categoryText,
                selectedCategory === "All Recipes" && styles.activeCategoryText,
              ]}
            >
              All {activeTab === "archived" ? "Archived " : ""}Recipes
            </Text>
          </TouchableOpacity>
          {categories.map((category) => (
            <TouchableOpacity
              key={category.id}
              style={[
                styles.categoryChip,
                selectedCategory === category.id && styles.activeCategoryChip,
              ]}
              activeOpacity={0.7}
              onPress={() => onSelectCategory(category.id)}
            >
              <Text
                style={[
                  styles.categoryText,
                  selectedCategory === category.id && styles.activeCategoryText,
                ]}
              >
                {category.name}
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      </View>
    </>
  )
}

function RecipesScreen() {
  const restaurantContext = useRestaurant()
  const restaurantId = restaurantContext?.restaurantId || null
  const navigation = useNavigation()
  const isFocused = useIsFocused()
  const navigationBar = useNavigationBar()
  navigationBar.useHidden()

  const [categories, setCategories] = useState([])
  const [items, setItems] = useState([])
  const [selectedCategory, setSelectedCategory] = useState("All Recipes")
  const [activeTab, setActiveTab] = useState("active")
  const [search, setSearch] = useState("")
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [categoryLoading, setCategoryLoading] = useState(false)
  const [indexComplete, setIndexComplete] = useState(false)
  const [listSettled, setListSettled] = useState(false)
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)

  const restaurantIdRef = useRef(restaurantId)
  const itemsRef = useRef([])
  const categoriesRef = useRef([])
  const indexCompleteRef = useRef(false)
  const listSavedAtRef = useRef(0)
  const sessionRef = useRef(0)
  const runRef = useRef(0)
  const firstFocusRef = useRef(true)
  const seenRestaurantRef = useRef(restaurantId)
  const persistChain = useRef(Promise.resolve())
  const actionsRef = useRef({})
  const indexingRef = useRef(new Set())
  const focusedRef = useRef(isFocused)
  const beginLibrarySyncRef = useRef(() => {})

  restaurantIdRef.current = restaurantId
  focusedRef.current = isFocused

  if (seenRestaurantRef.current !== restaurantId) {
    seenRestaurantRef.current = restaurantId
    firstFocusRef.current = true
    setSelectedCategory("All Recipes")
    setSearch("")
  }

  const publishItems = useCallback((nextItems) => {
    itemsRef.current = nextItems
    setItems(nextItems)
    setLoading(false)
  }, [])

  const persistList = useCallback((extra = {}) => {
    const id = restaurantIdRef.current
    if (!id) return Promise.resolve()
    const snapshot = {
      categories: categoriesRef.current,
      items: itemsRef.current,
      complete: extra.complete !== undefined ? extra.complete : indexCompleteRef.current,
      savedAt: extra.savedAt || listSavedAtRef.current || Date.now(),
    }
    persistChain.current = persistChain.current.then(async () => {
      await saveRecipeListCache(id, snapshot)
    }).catch((error) => {
      console.warn("Recipe list cache save failed:", error)
    })
    return persistChain.current
  }, [])

  const applyCategory = useCallback((categoryName, summaries, done, readStartedAt) => {
    const hasExisting = itemsRef.current.some((item) => item.category === categoryName)
    if (!done && hasExisting) return
    const cachedItems = getRecipeListCache(restaurantIdRef.current).items || []
    const next = mergeCategorySummaries(
      itemsRef.current.concat(cachedItems),
      summaries,
      categoryName,
      readStartedAt,
      restaurantIdRef.current
    )
    publishItems(next)
  }, [publishItems])

  const indexAll = useCallback(async (categoryList, isStale, options = {}) => {
    if (isStale()) return
    if (!categoryList?.length) {
      indexCompleteRef.current = true
      setIndexComplete(true)
      setListSettled(true)
      setLoading(false)
      return
    }

    const ordered = [...categoryList].sort(
      (a, b) => Number(a.archived === true) - Number(b.archived === true)
    )
    let failed = false

    await mapPool(ordered, INDEX_CONCURRENCY, async (category) => {
      if (isStale()) return
      indexingRef.current.add(category.name)
      const readStartedAt = Date.now()
      try {
        await readCategorySummaries(restaurantIdRef.current, category.name, isStale, (summaries, done) => {
          if (isStale()) return
          const hadRows = itemsRef.current.some((item) => item.category === category.name)
          if (done && summaries.length === 0 && hadRows && !options.trustEmpty) {
            return
          }
          applyCategory(category.name, summaries, done, readStartedAt)
          if (done) persistList()
        })
      } catch (error) {
        failed = true
        console.warn(`Failed to load recipes for ${category.name}:`, error?.message || error)
      }
    })

    if (isStale()) return
    if (failed) {
      setLoading(false)
      setListSettled(true)
      await persistList({ complete: false })
      return
    }

    const names = new Set(categoryList.map((category) => category.name))
    const pruned = itemsRef.current.filter((item) => names.has(item.category))
    const savedAt = Date.now()
    listSavedAtRef.current = savedAt
    indexCompleteRef.current = true
    setIndexComplete(true)
    setListSettled(true)
    publishItems(pruned)
    await persistList({ complete: true, savedAt })
  }, [applyCategory, persistList, publishItems])

  const refreshChanges = useCallback(async (isStale) => {
    const since = (listSavedAtRef.current || 0) - DELTA_OVERLAP_MS
    if (since <= 0 || isStale()) return
    const categoryList = categoriesRef.current || []

    await mapPool(categoryList, INDEX_CONCURRENCY, async (category) => {
      if (isStale()) return
      const changes = await readCategoryChanges(restaurantIdRef.current, category.name, since)
      if (isStale() || changes.length === 0) return
      const merged = new Map(itemsRef.current.map((item) => [`${item.category}:${item.id}`, item]))
      changes.forEach((summary) => {
        const key = `${summary.category}:${summary.id}`
        const previous = merged.get(key)
        merged.set(key, {
          ...summary,
          createdAt: summary.createdAt || previous?.createdAt || 0,
        })
      })
      publishItems(Array.from(merged.values()))
    })

    if (isStale()) return
    const savedAt = Date.now()
    listSavedAtRef.current = savedAt
    await persistList({ complete: true, savedAt })
  }, [persistList, publishItems])

  actionsRef.current = { applyCategory, persistList, indexAll, refreshChanges }

  useEffect(() => {
    const warm = getRecipeListCache(restaurantId)
    if (restaurantId && warm.loaded) {
      itemsRef.current = warm.items || []
      categoriesRef.current = warm.categories || []
      listSavedAtRef.current = warm.savedAt || 0
      indexCompleteRef.current = warm.complete === true
      setItems(warm.items || [])
      setCategories(warm.categories || [])
      setIndexComplete(warm.complete === true)
      setLoading(!((warm.items && warm.items.length > 0) || (warm.categories && warm.categories.length > 0)))
    } else {
      itemsRef.current = []
      categoriesRef.current = []
      listSavedAtRef.current = 0
      indexCompleteRef.current = false
      setItems([])
      setCategories([])
      setIndexComplete(false)
      setLoading(Boolean(restaurantId))
    }

    if (!restaurantId) {
      setListSettled(true)
      return undefined
    }

    setListSettled(false)
    const session = ++sessionRef.current
    let active = true
    let started = false
    let ready = false
    const isStale = () => !active || session !== sessionRef.current
    indexingRef.current = new Set()

    const beginLibrarySync = () => {
      if (!ready || started || isStale() || !focusedRef.current) return
      if (!getNetworkStatus()) {
        started = true
        setLoading(false)
        setListSettled(true)
        return
      }
      started = true
      const run = runRef.current
      const runIsStale = () => isStale() || run !== runRef.current
      const categoryList = categoriesRef.current
      if (!indexCompleteRef.current) {
        actionsRef.current.indexAll(categoryList, runIsStale)
      } else {
        setLoading(false)
        actionsRef.current.refreshChanges(runIsStale)
      }
    }
    beginLibrarySyncRef.current = beginLibrarySync

    const cacheReady = loadRecipeListCache(restaurantId).then(() => {
      if (isStale()) return
      const latest = getRecipeListCache(restaurantId)
      itemsRef.current = latest.items || []
      categoriesRef.current = latest.categories || []
      listSavedAtRef.current = latest.savedAt || 0
      indexCompleteRef.current = latest.complete === true
      setItems(latest.items || [])
      setCategories(latest.categories || [])
      setIndexComplete(latest.complete === true)
      setLoading(!((latest.items && latest.items.length > 0) || (latest.categories && latest.categories.length > 0)))
    }).catch((error) => {
      console.warn("Recipe list cache load failed:", error)
    })

    const unsubscribe = onSnapshot(
      getRestaurantDoc(restaurantId, "recipes", "categories"),
      async (snap) => {
        if (isStale()) return
        const nextCategories = snap.exists() ? parseCategoriesDocument(snap.data()) : []
        categoriesRef.current = nextCategories
        setCategories(nextCategories)
        if (nextCategories.length > 0) setLoading(false)

        if (!started) {
          try {
            await cacheReady
          } catch (error) {
            console.warn("Recipe list cache load failed:", error)
          }
          if (isStale() || started) return
          categoriesRef.current = nextCategories
          setCategories(nextCategories)
          const fromCache = snap.metadata?.fromCache === true
          const waitingForServer = fromCache
            && nextCategories.length === 0
            && !indexCompleteRef.current
            && itemsRef.current.length === 0
            && getNetworkStatus()
          if (waitingForServer) return
          ready = true
          beginLibrarySync()
          return
        }

        if (!getNetworkStatus()) {
          actionsRef.current.persistList()
          return
        }

        const known = new Set(itemsRef.current.map((item) => item.category))
        const newcomers = nextCategories.filter((category) => !known.has(category.name))
        if (newcomers.length === 0) {
          actionsRef.current.persistList()
          return
        }

        newcomers.forEach((category) => {
          if (indexingRef.current.has(category.name)) return
          indexingRef.current.add(category.name)
          const readStartedAt = Date.now()
          readCategorySummaries(restaurantId, category.name, isStale, (summaries, done) => {
            if (isStale()) return
            actionsRef.current.applyCategory(category.name, summaries, done, readStartedAt)
            if (done) actionsRef.current.persistList()
          }).catch((error) => {
            console.warn(`Failed to load new category ${category.name}:`, error?.message || error)
          })
        })
      },
      (error) => {
        console.warn("Recipe category listener failed:", error?.message || error)
        if (!isStale()) {
          setLoading(false)
          setListSettled(true)
        }
      }
    )

    return () => {
      active = false
      if (beginLibrarySyncRef.current === beginLibrarySync) {
        beginLibrarySyncRef.current = () => {}
      }
      unsubscribe()
    }
  }, [restaurantId])

  useEffect(() => {
    if (!isFocused || !restaurantId || !selectedCategory || selectedCategory === "All Recipes") return undefined
    const session = sessionRef.current
    const run = runRef.current
    const categoryName = selectedCategory
    const isStale = () => session !== sessionRef.current || run !== runRef.current
    if (!getNetworkStatus()) return undefined

    const hasRows = itemsRef.current.some((item) => item.category === categoryName)
    if (!hasRows) setCategoryLoading(true)
    const readStartedAt = Date.now()

    readCategorySummaries(restaurantId, categoryName, isStale, (summaries, done) => {
      if (isStale()) return
      const hadRows = itemsRef.current.some((item) => item.category === categoryName)
      if (done && summaries.length === 0 && hadRows) return
      actionsRef.current.applyCategory(categoryName, summaries, done, readStartedAt)
      if (done) actionsRef.current.persistList()
    }).catch((error) => {
      console.warn(`Failed to refresh category ${categoryName}:`, error?.message || error)
    }).finally(() => {
      if (!isStale()) setCategoryLoading(false)
    })

    return undefined
  }, [selectedCategory, restaurantId, isFocused])

  useFocusEffect(
    useCallback(() => {
      if (!restaurantId) return
      const opening = firstFocusRef.current
      if (opening) firstFocusRef.current = false
      beginLibrarySyncRef.current()
      if (opening) return

      const latest = getRecipeListCache(restaurantId)
      if (latest.loaded) {
        itemsRef.current = latest.items || []
        setItems(latest.items || [])
        if (latest.categories?.length) {
          categoriesRef.current = latest.categories
          setCategories(latest.categories)
        }
      }

      if (!indexCompleteRef.current || !getNetworkStatus()) return
      const session = sessionRef.current
      const run = runRef.current
      actionsRef.current.refreshChanges(
        () => session !== sessionRef.current || run !== runRef.current
      )
    }, [restaurantId])
  )

  useEffect(() => {
    setVisibleCount(PAGE_SIZE)
  }, [selectedCategory, activeTab, search, restaurantId])

  const onRefresh = useCallback(async () => {
    if (!restaurantIdRef.current) return
    setRefreshing(true)
    const session = sessionRef.current
    const run = ++runRef.current
    const isStale = () => session !== sessionRef.current || run !== runRef.current
    try {
      if (!getNetworkStatus()) return
      let categoryList = categoriesRef.current
      if (!categoryList.length) {
        const snap = await getDoc(getRestaurantDoc(restaurantIdRef.current, "recipes", "categories"))
        if (isStale()) return
        categoryList = snap.exists() ? parseCategoriesDocument(snap.data()) : []
        categoriesRef.current = categoryList
        setCategories(categoryList)
      }
      indexCompleteRef.current = false
      setIndexComplete(false)
      await actionsRef.current.indexAll(categoryList, isStale, { trustEmpty: true })
    } finally {
      if (!isStale()) setRefreshing(false)
    }
  }, [])

  const loadMore = useCallback(() => {
    setVisibleCount((count) => count + PAGE_SIZE)
  }, [])

  const archivedNames = useMemo(
    () => new Set(categories.filter((category) => category.archived).map((category) => category.name)),
    [categories]
  )

  const libraryItems = useMemo(() => {
    return items.filter((item) => {
      const categoryArchived = archivedNames.has(item.category)
      const inTab = activeTab === "archived"
        ? item.archived || categoryArchived
        : !item.archived && !categoryArchived
      if (!inTab) return false
      if (selectedCategory !== "All Recipes" && item.category !== selectedCategory) return false
      return true
    }).sort(byCreated)
  }, [items, archivedNames, activeTab, selectedCategory])

  const visibleRecipes = useMemo(() => {
    const term = search.trim().toLowerCase()
    const matched = term
      ? libraryItems.filter((item) => (item.searchText || "").includes(term))
      : libraryItems
    if (term || selectedCategory !== "All Recipes") return matched
    return matched.slice(0, visibleCount)
  }, [libraryItems, search, selectedCategory, visibleCount])

  const chipCategories = useMemo(
    () => categories.filter((category) => (activeTab === "archived" ? category.archived : !category.archived)),
    [categories, activeTab]
  )

  const subtitle = libraryItems.length === 0 && categories.length === 0 && !indexComplete
    ? "Loading..."
    : `${libraryItems.length} ${activeTab === "archived" ? "Archived " : ""}Recipes`

  const indexPending = !indexComplete && !listSettled
  const searching = search.trim().length > 0 && visibleRecipes.length === 0 && indexPending
  const showLoading = !searching && visibleRecipes.length === 0 && !listSettled && (loading || categoryLoading || !indexComplete)
  const showEmptySearch = search.trim().length > 0 && visibleRecipes.length === 0 && !searching
  const showLoadMore = search.trim().length === 0
    && selectedCategory === "All Recipes"
    && libraryItems.length > 0
    && (visibleCount < libraryItems.length || indexPending)

  const renderRecipe = useCallback(({ item }) => (
    <View style={styles.recipesContainer}>
      <TouchableOpacity
        style={styles.recipeCard}
        activeOpacity={0.7}
        onPress={() => navigation.navigate("RecipeDetail", { recipeId: item.id, category: item.category })}
      >
        <Image
          source={{ uri: item.thumb }}
          style={styles.recipeImage}
          contentFit="cover"
          cachePolicy="disk"
          recyclingKey={`${item.category}:${item.id}`}
          placeholder={{ blurhash: "L6PZfSi_.AyE_3t7t7R**0o#DgR4" }}
          transition={200}
        />
        <View style={styles.recipeInfo}>
          <Text style={styles.recipeName}>{item.name}</Text>
          <Text style={styles.recipeCategory}>{item.category}</Text>
        </View>
      </TouchableOpacity>
    </View>
  ), [navigation])

  headerBridge.subtitle = subtitle
  headerBridge.activeTab = activeTab
  headerBridge.onTabChange = setActiveTab
  headerBridge.search = search
  headerBridge.onSearch = setSearch
  headerBridge.categories = chipCategories
  headerBridge.selectedCategory = selectedCategory
  headerBridge.onSelectCategory = setSelectedCategory

  const listEmpty = searching ? (
    <View style={styles.recipesContainer}>
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color={Colors.primary} />
        <Text style={styles.loadingText}>Searching recipes...</Text>
      </View>
    </View>
  ) : showLoading ? (
    <View style={styles.recipesContainer}>
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color={Colors.primary} />
        <Text style={styles.loadingText}>Loading recipes...</Text>
      </View>
    </View>
  ) : showEmptySearch ? (
    <View style={styles.recipesContainer}>
      <View style={styles.emptyContainer}>
        <Text style={styles.emptyText}>No recipes found</Text>
        <Text style={styles.emptySubtext}>Try a different search term</Text>
      </View>
    </View>
  ) : null

  const listFooter = showLoadMore ? (
    <View style={styles.recipesContainer}>
      <TouchableOpacity
        style={styles.loadMoreButton}
        onPress={loadMore}
        disabled={visibleCount >= libraryItems.length && indexPending}
        activeOpacity={0.7}
      >
        {visibleCount >= libraryItems.length && indexPending ? (
          <ActivityIndicator size="small" color={Colors.primary} />
        ) : (
          <Text style={styles.loadMoreText}>Load More Recipes</Text>
        )}
      </TouchableOpacity>
    </View>
  ) : null

  return (
    <SafeAreaView style={styles.container} edges={["top", "left", "right"]}>
      <FlatList
        style={styles.list}
        data={showLoading || showEmptySearch || searching ? [] : visibleRecipes}
        keyExtractor={(item) => `${item.category}:${item.id}`}
        renderItem={renderRecipe}
        extraData={`${search}|${selectedCategory}|${activeTab}|${subtitle}|${indexComplete}`}
        ListHeaderComponent={StableRecipeHeader}
        ListEmptyComponent={listEmpty}
        ListFooterComponent={listFooter}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        initialNumToRender={8}
        maxToRenderPerBatch={8}
        windowSize={7}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} />
        }
      />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.background,
  },
  list: {
    flex: 1,
  },
  scrollView: {
    flex: 1,
  },
  header: {
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.lg + getAndroidTitleMargin(),
    paddingBottom: Spacing.md,
  },
  appTitle: {
    fontSize: Typography.xxl,
    fontFamily: Typography.fontBold,
    color: Colors.primary,
    textAlign: "center",
  },
  title: {
    fontSize: 22,
    fontFamily: Typography.fontBold,
    color: Colors.textPrimary,
  },
  date: {
    fontSize: Typography.md,
    color: Colors.textSecondary,
    marginTop: Spacing.xs,
  },
  subtitleContainer: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: Spacing.sm,
  },
  subtitle: {
    fontFamily: Typography.fontRegular,
    opacity: 0.7,
    fontSize: Typography.sm,
    color: Colors.textSecondary,
  },
  cacheIndicator: {
    fontSize: Typography.xs,
    color: Colors.primary,
    fontFamily: Typography.fontMedium,
    fontStyle: "italic",
  },
  loadingContainer: {
    alignItems: "center",
    marginTop: 40,
  },
  loadingText: {
    marginTop: Spacing.md,
    fontSize: Typography.sm,
    color: Colors.textSecondary,
    fontFamily: Typography.fontRegular,
  },
  searchContainer: {
    paddingHorizontal: Spacing.lg,
    marginBottom: Spacing.lg,
  },
  searchBar: {
    backgroundColor: Colors.gray50,
    borderRadius: 12,
    padding: Spacing.sm,
    borderWidth: 1,
    borderColor: Colors.border,
    flexDirection: "row",
    alignItems: "center",
  },
  searchIcon: {
    marginRight: Spacing.sm,
  },
  searchInput: {
    flex: 1,
    color: Colors.textPrimary,
    fontSize: Typography.base,
    fontFamily: Typography.fontRegular,
  },
  clearButton: {
    marginLeft: Spacing.sm,
    padding: 2,
  },
  cacheStatus: {
    fontSize: Typography.xs,
    color: Colors.primary,
    fontFamily: Typography.fontMedium,
    textAlign: "center",
    marginTop: Spacing.xs,
    opacity: 0.7,
  },
  searchPlaceholder: {
    color: Colors.gray400,
    fontSize: Typography.base,
  },
  categoriesContainer: {
    marginBottom: Spacing.lg,
  },
  categoriesScroll: {
    paddingLeft: Spacing.lg,
  },
  sectionTitle: {
    fontSize: Typography.lg,
    fontWeight: Typography.bold,
    color: Colors.textPrimary,
    paddingHorizontal: Spacing.lg,
    marginBottom: Spacing.md,
  },
  categoryChip: {
    backgroundColor: Colors.gray100,
    paddingHorizontal: Spacing.lg,
    paddingVertical: Spacing.md,
    borderRadius: 50,
    marginRight: Spacing.sm,
  },
  activeCategoryChip: {
    backgroundColor: Colors.primary,
  },
  categoryText: {
    fontSize: Typography.sm,
    color: Colors.textSecondary,
    fontWeight: Typography.medium,
  },
  activeCategoryText: {
    color: Colors.background,
  },
  recipesContainer: {
    paddingHorizontal: Spacing.lg,
  },
  recipeCard: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: Colors.background,
    borderRadius: 16,
    padding: Spacing.md,
    marginBottom: Spacing.md,
    shadowColor: "#000",
    shadowOffset: {
      width: 0,
      height: 2,
    },
    shadowOpacity: 0.1,
    shadowRadius: 8,
    elevation: 3,
    borderWidth: 1,
    borderColor: Colors.borderLight,
  },
  recipeImage: {
    width: 100,
    height: 100,
    borderRadius: 15,
    backgroundColor: Colors.gray100,
    marginRight: Spacing.md,
  },
  recipeImagePlaceholder: {
    width: 100,
    height: 100,
    borderRadius: 15,
    backgroundColor: Colors.gray100,
    justifyContent: "center",
    alignItems: "center",
  },
  recipeInfo: {
    flex: 1,
  },
  recipeName: {
    fontSize: Typography.base,
    fontWeight: Typography.semibold,
    color: Colors.textPrimary,
    marginBottom: 2,
  },
  recipeCategory: {
    fontSize: Typography.sm,
    color: Colors.textSecondary,
    marginBottom: 2,
  },
  recipeTime: {
    fontSize: Typography.xs,
    color: Colors.gray400,
  },
  tabsContainer: {
    flexDirection: "row",
    marginHorizontal: Spacing.lg,
    marginBottom: Spacing.md,
    backgroundColor: Colors.gray100,
    borderRadius: 12,
    padding: 4,
  },
  tab: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: Spacing.sm,
    paddingHorizontal: Spacing.md,
    borderRadius: 8,
  },
  activeTab: {
    backgroundColor: Colors.primary,
  },
  tabIcon: {
    marginRight: 6,
  },
  tabText: {
    fontSize: Typography.base,
    fontFamily: Typography.fontMedium,
    color: Colors.textSecondary,
  },
  activeTabText: {
    color: Colors.background,
    fontFamily: Typography.fontSemibold,
  },
  loadMoreButton: {
    backgroundColor: Colors.gray100,
    paddingVertical: Spacing.md,
    paddingHorizontal: Spacing.lg,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    marginTop: Spacing.md,
    marginBottom: Spacing.md,
    borderWidth: 1,
    borderColor: Colors.border,
  },
  loadMoreText: {
    fontSize: Typography.base,
    fontFamily: Typography.fontMedium,
    color: Colors.primary,
  },
  emptyContainer: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: Spacing.xxl * 2,
    paddingHorizontal: Spacing.lg,
  },
  emptyText: {
    fontSize: Typography.lg,
    fontFamily: Typography.fontMedium,
    color: Colors.textSecondary,
    marginTop: Spacing.md,
    textAlign: "center",
  },
  emptySubtext: {
    fontSize: Typography.base,
    fontFamily: Typography.fontRegular,
    color: Colors.gray400,
    marginTop: Spacing.sm,
    textAlign: "center",
  },
})

export default RecipesScreen
