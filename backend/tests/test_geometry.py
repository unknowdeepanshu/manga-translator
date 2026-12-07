from app.utils.geometry import (
    bbox_to_polygon,
    iou_bbox,
    point_in_polygon,
    polygon_centroid,
    polygon_intersection_area,
    polygon_to_bbox,
    text_orientation,
)


def test_bbox_roundtrip():
    box = [10, 20, 30, 40]
    poly = bbox_to_polygon(box)
    assert polygon_to_bbox(poly) == box


def test_vertical_orientation():
    poly = [[10, 10], [18, 10], [18, 80], [10, 80]]
    assert text_orientation(poly) == "vertical"


def test_iou():
    a = [0, 0, 10, 10]
    b = [5, 5, 10, 10]
    assert 0.1 < iou_bbox(a, b) < 0.3


def test_polygon_centroid_and_intersection():
    bubble = [[0, 0], [20, 0], [20, 20], [0, 20]]
    text = [[5, 5], [15, 5], [15, 15], [5, 15]]
    assert polygon_centroid(text) == (10, 10)
    assert point_in_polygon(polygon_centroid(text), bubble)
    assert polygon_intersection_area(text, bubble) >= 100
    assert polygon_intersection_area(text, [[25, 25], [30, 25], [30, 30], [25, 30]]) == 0
