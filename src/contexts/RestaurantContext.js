import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import { auth } from '../../firebase';
import { onAuthStateChanged } from 'firebase/auth';
import { doc, getDoc, enableNetwork, collection, getDocs } from 'firebase/firestore';
import { db } from '../../firebase';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { normalizeRestaurantName, RESTAURANT_NAMES, getRestaurantDisplayName } from '../utils/restaurantUtils';
import { loadRecipeListCache } from '../utils/recipeCache';
import { navigateHome } from '../navigation/navigationRef';

const CURRENT_RESTAURANT_ID_KEY = 'currentRestaurantId';

const RestaurantContext = createContext();

export const useRestaurant = () => {
  const context = useContext(RestaurantContext);
  if (!context) {
    throw new Error('useRestaurant must be used within a RestaurantProvider');
  }
  return context;
};

export const RestaurantProvider = ({ children }) => {
  const [activeRestaurantId, setActiveRestaurantId] = useState(null);
  const [primaryRestaurantId, setPrimaryRestaurantId] = useState(null);
  const [allowedRestaurantIds, setAllowedRestaurantIds] = useState([]);
  const [availableRestaurants, setAvailableRestaurants] = useState([]); // [{ id, name }]
  const [restaurantMetadata, setRestaurantMetadata] = useState({}); // { restaurantId: { name: string } }
  const [user, setUser] = useState(null);
  const [userProfile, setUserProfile] = useState(null);
  const [memberships, setMemberships] = useState([]);
  const [loading, setLoading] = useState(true);
  const authRequestId = useRef(0);

  // Helper to fetch restaurant metadata (name)
  const fetchRestaurantMetadata = async (restaurantIds) => {
    const metadata = {};
    for (const id of restaurantIds) {
      try {
        const restaurantDocRef = doc(db, 'restaurants', id);
        const restaurantDoc = await getDoc(restaurantDocRef);
        if (restaurantDoc.exists()) {
          const data = restaurantDoc.data();
          metadata[id] = {
            name: data.name || data.restaurantName || id,
          };
        } else {
          metadata[id] = { name: id }; // Fallback to ID if doc doesn't exist
        }
      } catch (error) {
        console.warn(`Failed to fetch metadata for restaurant ${id}:`, error);
        metadata[id] = { name: id };
      }
    }
    return metadata;
  };

  // Initialize restaurant context on login
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
      const requestId = ++authRequestId.current;
      setUser(currentUser);
      console.log('Current user information:', currentUser ? currentUser.uid : null);
      if (currentUser) {
        setLoading(true);
        setAllowedRestaurantIds([]);
        setAvailableRestaurants([]);
        setActiveRestaurantId(null);
        setUserProfile(null);
        setMemberships([]);
        let selectedRestaurantId = null;
        let loaded = false;
        for (let attempt = 0; attempt < 2 && !loaded; attempt += 1) {
        try {
          // Ensure Firestore network is enabled
          await enableNetwork(db);
          if (requestId !== authRequestId.current) return;

          // Step 1: Fetch the user's default restaurantId from Firestore
          const userDocRef = doc(db, 'users', currentUser.uid);
          const userDoc = await getDoc(userDocRef);
          if (requestId !== authRequestId.current) return;

          if (!userDoc.exists()) {
            console.warn('No user document found.');
            setUserProfile(null);
            setMemberships([]);
            setActiveRestaurantId(null);
            setAllowedRestaurantIds([]);
            setLoading(false);
            return;
          }

          const userData = userDoc.data();
          setUserProfile(userData);
          try {
            const membershipSnap = await getDocs(collection(db, 'users', currentUser.uid, 'memberships'));
            setMemberships(membershipSnap.docs.map((membershipDoc) => ({
              id: membershipDoc.id,
              restaurantId: membershipDoc.id,
              ...membershipDoc.data(),
            })));
          } catch (membershipError) {
            console.warn('Could not load restaurant memberships:', membershipError);
            setMemberships([]);
          }
          const primaryId = userData.restaurantId;
          setPrimaryRestaurantId(primaryId);
          console.log('Fetched primary restaurantId:', primaryId);

          // Step 2: Get allowed restaurant IDs from users/{uid}.restaurantIds
          // Fallback to [primaryRestaurantId] if restaurantIds is missing/empty
          let userRestaurantIds = userData.restaurantIds;
          if (!Array.isArray(userRestaurantIds) || userRestaurantIds.length === 0) {
            userRestaurantIds = primaryId ? [primaryId] : [];
            console.log('No restaurantIds array found, using primary restaurantId');
          } else {
            console.log('Fetched restaurantIds array:', userRestaurantIds);
          }

          // Step 3: Build allowedRestaurantIds ensuring primaryRestaurantId is included
          const combinedIds = primaryId 
            ? [primaryId, ...userRestaurantIds]
            : userRestaurantIds;
          const uniqueIds = [...new Set(combinedIds.filter(Boolean))]; // Remove null/undefined and dedupe
          setAllowedRestaurantIds(uniqueIds);
          console.log('Allowed restaurant IDs:', uniqueIds);

          if (uniqueIds.length === 0) {
            console.warn('No restaurant IDs available for the user.');
            setActiveRestaurantId(null);
            setAllowedRestaurantIds([]);
            setAvailableRestaurants([]);
            setLoading(false);
            return;
          }

          // Step 4: Fetch restaurant metadata for UI and build availableRestaurants
          const metadata = await fetchRestaurantMetadata(uniqueIds);
          if (requestId !== authRequestId.current) return;
          setRestaurantMetadata(metadata);
          
          // Build availableRestaurants array: [{ id, name }]
          const restaurants = uniqueIds.map(id => ({
            id,
            name: metadata[id]?.name || id
          }));
          setAvailableRestaurants(restaurants);
          console.log('Available restaurants:', restaurants);

          // Step 5: Read AsyncStorage for active restaurant
          selectedRestaurantId = primaryId;
          try {
            const savedRestaurantId = await AsyncStorage.getItem(CURRENT_RESTAURANT_ID_KEY);
            if (savedRestaurantId && uniqueIds.includes(savedRestaurantId)) {
              selectedRestaurantId = savedRestaurantId;
              console.log('Using saved restaurant ID from AsyncStorage:', selectedRestaurantId);
            } else {
              if (savedRestaurantId) {
                console.log('Saved restaurant ID is not in allowed list, using primary');
                // Overwrite AsyncStorage with primary
                if (primaryId) {
                  await AsyncStorage.setItem(CURRENT_RESTAURANT_ID_KEY, primaryId);
                }
              }
              console.log('Using primary restaurant ID:', selectedRestaurantId);
            }
          } catch (error) {
            console.warn('Error reading AsyncStorage, using primary:', error);
          }

          // Step 6: Verify restaurant exists and set active
          const restaurantDocRef = doc(db, 'restaurants', selectedRestaurantId);
          const restaurantDoc = await getDoc(restaurantDocRef);
          if (requestId !== authRequestId.current) return;

          if (restaurantDoc.exists()) {
            setActiveRestaurantId(selectedRestaurantId);
            console.log(`User logged into restaurant: ${selectedRestaurantId}`);
            
            // Persist to AsyncStorage
            try {
              await AsyncStorage.setItem(CURRENT_RESTAURANT_ID_KEY, selectedRestaurantId);
            } catch (error) {
              console.warn('Error saving active restaurant to AsyncStorage:', error);
            }
            
            // Warm the recipe list cache only. The library screen loads recipes on demand.
            loadRecipeListCache(selectedRestaurantId).catch((error) => {
              console.warn('Recipe list cache preload failed:', error);
            });
          } else {
            console.error('Restaurant ID does not exist.');
            setActiveRestaurantId(null);
          }
          loaded = true;
        } catch (error) {
          if (requestId !== authRequestId.current) return;
          const retryable = String(error && error.message ? error.message : '').includes('Target ID already exists');
          if (retryable && attempt === 0) {
            console.warn('Retrying restaurant load after Firestore connection conflict');
            await new Promise((resolve) => setTimeout(resolve, 600));
            continue;
          }
          console.error('Error verifying restaurant ID:', error);
          let fallbackId = selectedRestaurantId;
          if (!fallbackId) {
            try {
              fallbackId = await AsyncStorage.getItem(CURRENT_RESTAURANT_ID_KEY);
            } catch (storageError) {
              console.warn('Error reading saved restaurant after verification failure:', storageError);
            }
          }
          if (fallbackId) {
            setActiveRestaurantId(fallbackId);
            loadRecipeListCache(fallbackId).catch((cacheError) => {
              console.warn('Recipe list cache preload failed:', cacheError);
            });
          } else {
            setActiveRestaurantId(null);
          }
          loaded = true;
        }
        }
      } else {
        setActiveRestaurantId(null);
        setPrimaryRestaurantId(null);
        setAllowedRestaurantIds([]);
        setAvailableRestaurants([]);
        setRestaurantMetadata({});
        setUserProfile(null);
        setMemberships([]);
      }
      if (requestId === authRequestId.current) {
        setLoading(false);
      }
    });

    return unsubscribe;
  }, []);

  // Function to switch restaurants. Selecting the active restaurant does no work.
  const switchRestaurant = async (newRestaurantId) => {
    if (!newRestaurantId || newRestaurantId === activeRestaurantId) {
      return { changed: false };
    }
    if (!allowedRestaurantIds.includes(newRestaurantId)) {
      throw new Error('That restaurant is not available on this account.');
    }

    const previousId = activeRestaurantId;

    try {
      await AsyncStorage.setItem(CURRENT_RESTAURANT_ID_KEY, newRestaurantId);
      await loadRecipeListCache(newRestaurantId);
      setActiveRestaurantId(newRestaurantId);
      navigateHome();
      console.log(`Switched to restaurant: ${newRestaurantId}`);
      return { changed: true };
    } catch (error) {
      console.error('Error switching restaurant:', error);
      if (previousId) {
        try {
          await AsyncStorage.setItem(CURRENT_RESTAURANT_ID_KEY, previousId);
        } catch (restoreError) {
          console.warn('Could not restore the previous restaurant:', restoreError);
        }
      }
      throw error;
    }
  };

  // For backwards compatibility: restaurantId is an alias for activeRestaurantId
  const restaurantId = activeRestaurantId;

  const value = {
    // Primary API
    activeRestaurantId,
    primaryRestaurantId,
    allowedRestaurantIds,
    availableRestaurants, // [{ id, name }]
    restaurantMetadata,
    switchRestaurant,
    
    // Backwards compatibility
    restaurantId, // Alias for activeRestaurantId
    restaurantDisplayName: restaurantId ? getRestaurantDisplayName(restaurantId) : null,
    user,
    userProfile,
    memberships,
    loading,
    setRestaurantId: switchRestaurant, // Alias for switchRestaurant for backwards compatibility
    
    // Legacy (kept for compatibility)
    normalizeRestaurantName,
  };

  // Console log for debugging
  console.log('Current Active Restaurant ID:', activeRestaurantId);
  console.log('Allowed Restaurant IDs:', allowedRestaurantIds);

  // Helper function to manually set restaurant ID (for testing)
  const changeRestaurantId = (newId) => {
    console.log('Changing restaurant ID to:', newId);
    switchRestaurant(newId);
  };

  // Make changeRestaurantId available globally for testing
  global.changeRestaurantId = changeRestaurantId;

  return (
    <RestaurantContext.Provider value={value}>
      {children}
    </RestaurantContext.Provider>
  );
};
