#include <cstddef>

#include <emscripten/emscripten.h>
#include <yoga/Yoga.h>
#include <yoga/node/Node.h>

namespace {
// Keep the config alive for the lifetime of the module, not the layout tree.
YGConfigRef config() {
  static const auto config = [] {
    auto value = YGConfigNew();
    YGConfigSetUseWebDefaults(value, true);
    // Design units aren't device pixels; don't quantize PDF coordinates.
    YGConfigSetPointScaleFactor(value, 0);
    return value;
  }();
  return config;
}

struct Item {
  float widthOrLeft;
  unsigned line;
};
static_assert(sizeof(Item) == 8 && offsetof(Item, line) == 4);
}

extern "C" {
EMSCRIPTEN_KEEPALIVE Item* row_items(unsigned count) {
  return new Item[count];
}

EMSCRIPTEN_KEEPALIVE void free_row_items(Item* items) {
  delete[] items;
}

EMSCRIPTEN_KEEPALIVE void layout_row(
    Item* items, unsigned count, float width, float gap, int spaceBetween, int wrap) {
  const auto cfg = config();
  const auto row = YGNodeNewWithConfig(cfg);
  YGNodeStyleSetWidth(row, width);
  YGNodeStyleSetFlexDirection(row, YGFlexDirectionRow);
  YGNodeStyleSetAlignItems(row, YGAlignFlexStart);
  YGNodeStyleSetFlexWrap(row, wrap ? YGWrapWrap : YGWrapNoWrap);
  YGNodeStyleSetJustifyContent(
      row, spaceBetween ? YGJustifySpaceBetween : YGJustifyFlexStart);
  YGNodeStyleSetGap(row, YGGutterColumn, gap);

  for (unsigned i = 0; i < count; ++i) {
    auto child = YGNodeNewWithConfig(cfg);
    YGNodeStyleSetWidth(child, items[i].widthOrLeft);
    // PDF nodes are measured/painted by jsPDF and cannot be flex-resized.
    YGNodeStyleSetFlexShrink(child, 0);
    YGNodeInsertChild(row, child, i);
  }

  YGNodeCalculateLayout(row, YGUndefined, YGUndefined, YGDirectionLTR);
  for (unsigned i = 0; i < count; ++i) {
    const auto child = YGNodeGetChild(row, i);
    items[i] = {
        YGNodeLayoutGetLeft(child),
        // Use the pinned core's line index: zero-height boxes share a top offset.
        static_cast<unsigned>(facebook::yoga::resolveRef(child)->getLineIndex()),
    };
  }
  YGNodeFreeRecursive(row);
}
}
