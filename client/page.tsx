import { useContext, useLayoutEffect, useState, type ReactNode } from "react";
import { View } from "react-native";
import { PageVisible } from "./data.ts";

// 首次打开才挂载，离开时保留滚动位置和筛选，子页随父页暂停查询。
export function Page({ visible, children }: { visible: boolean; children: ReactNode }) {
  const active = useContext(PageVisible) && visible;
  const [visited, setVisited] = useState(active);
  useLayoutEffect(() => { if (active) setVisited(true); }, [active]);
  if (!visited && !active) return null;
  return <PageVisible.Provider value={active}>
    <View pointerEvents={active ? "auto" : "none"} accessibilityElementsHidden={!active}
      importantForAccessibility={active ? "auto" : "no-hide-descendants"}
      aria-hidden={!active}
      style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, opacity: active ? 1 : 0, zIndex: active ? 1 : 0 }}>
      {children}
    </View>
  </PageVisible.Provider>;
}
