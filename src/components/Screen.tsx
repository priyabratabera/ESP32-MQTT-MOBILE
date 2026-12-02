import { BottomTabBarHeightContext } from 'expo-router/tabs';
import { useContext, useState, type ReactNode } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { C } from '@/lib/theme';

/**
 * Scrollable page body with pull-to-refresh and the console's dark background.
 * Outside the tab bar, the content is padded above the phone's navigation bar / gesture area.
 */
export default function Screen({ children, onRefresh }: { children: ReactNode; onRefresh?: () => Promise<unknown> | void }) {
  const [refreshing, setRefreshing] = useState(false);
  const insets = useSafeAreaInsets();
  const inTabs = useContext(BottomTabBarHeightContext) !== undefined;
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: C.bg }}
      contentContainerStyle={{ padding: 16, paddingBottom: 32 + (inTabs ? 0 : insets.bottom) }}
      keyboardShouldPersistTaps="handled"
      refreshControl={
        onRefresh ? (
          <RefreshControl
            tintColor={C.brand}
            colors={[C.brand]}
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              try {
                await onRefresh();
              } finally {
                setRefreshing(false);
              }
            }}
          />
        ) : undefined
      }
    >
      <View style={{ gap: 16 }}>{children}</View>
    </ScrollView>
  );
}
