import numpy as np

from app.services.ocr_engine import parse_predict_result


def test_parse_predict_result_accepts_numpy_arrays():
    result = {
        "rec_polys": np.array([[[1, 2], [11, 2], [11, 8], [1, 8]]]),
        "rec_texts": np.array(["hello"]),
        "rec_scores": np.array([0.95]),
    }

    regions = parse_predict_result(result)

    assert regions == [
        {
            "polygon": [[1.0, 2.0], [11.0, 2.0], [11.0, 8.0], [1.0, 8.0]],
            "text": "hello",
            "confidence": 0.95,
        }
    ]
