#include <cmath>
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

YGSize measureGridCell(
    YGNodeConstRef node, float, YGMeasureMode, float, YGMeasureMode) {
  return {0, *static_cast<const float*>(YGNodeGetContext(node))};
}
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

EMSCRIPTEN_KEEPALIVE float* grid_buffer(unsigned count) {
  return new float[count];
}

EMSCRIPTEN_KEEPALIVE void free_grid_buffer(float* buffer) {
  delete[] buffer;
}

// Positive columns are points, negative columns are fraction weights. NaN
// rows are auto. Each cell starts with its intrinsic height and column span,
// and returns its stretched layout rectangle in four floats.
EMSCRIPTEN_KEEPALIVE void layout_grid(
    float* buffer, unsigned columns, unsigned rows, unsigned count, float width,
    float columnGap, float rowGap) {
  const auto cfg = config();
  const auto grid = YGNodeNewWithConfig(cfg);
  YGNodeStyleSetDisplay(grid, YGDisplayGrid);
  YGNodeStyleSetWidth(grid, width);
  YGNodeStyleSetAlignContent(grid, YGAlignFlexStart);
  YGNodeStyleSetJustifyContent(grid, YGJustifyFlexStart);
  YGNodeStyleSetAlignItems(grid, YGAlignStretch);
  YGNodeStyleSetJustifyItems(grid, YGJustifyStretch);
  YGNodeStyleSetGap(grid, YGGutterColumn, columnGap);
  YGNodeStyleSetGap(grid, YGGutterRow, rowGap);
  YGNodeStyleSetGridTemplateColumnsCount(grid, columns);
  for (unsigned i = 0; i < columns; ++i) {
    const float track = buffer[i];
    if (track < 0) {
      YGNodeStyleSetGridTemplateColumnMinMax(
          grid, i, YGGridTrackTypePoints, 0, YGGridTrackTypeFr, -track);
    } else {
      YGNodeStyleSetGridTemplateColumn(grid, i, YGGridTrackTypePoints, track);
    }
  }
  YGNodeStyleSetGridTemplateRowsCount(grid, rows);
  for (unsigned i = 0; i < rows; ++i) {
    const float track = buffer[columns + i];
    YGNodeStyleSetGridTemplateRow(
        grid, i, std::isnan(track) ? YGGridTrackTypeAuto : YGGridTrackTypePoints,
        std::isnan(track) ? 0 : track);
  }
  auto* cells = buffer + columns + rows;
  for (unsigned i = 0; i < count; ++i) {
    const auto child = YGNodeNewWithConfig(cfg);
    auto* cell = cells + i * 4;
    if (cell[1] > 1) YGNodeStyleSetGridColumnEndSpan(child, static_cast<int>(cell[1]));
    YGNodeSetContext(child, cell);
    YGNodeSetMeasureFunc(child, measureGridCell);
    YGNodeInsertChild(grid, child, i);
  }
  YGNodeCalculateLayout(grid, YGUndefined, YGUndefined, YGDirectionLTR);
  for (unsigned i = 0; i < count; ++i) {
    auto* cell = cells + i * 4;
    const auto child = YGNodeGetChild(grid, i);
    cell[0] = YGNodeLayoutGetLeft(child);
    cell[1] = YGNodeLayoutGetTop(child);
    cell[2] = YGNodeLayoutGetWidth(child);
    cell[3] = YGNodeLayoutGetHeight(child);
  }
  YGNodeFreeRecursive(grid);
}
}
