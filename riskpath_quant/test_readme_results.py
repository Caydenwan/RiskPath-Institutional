"""The README results section must match the committed result files (run readme_results.py to fix)."""
import readme_results as rr


def test_readme_results_are_up_to_date():
    text = rr.README.read_text()
    assert rr.splice(text, rr.render(*rr.load_inputs())) == text, 'run: python riskpath_quant/readme_results.py'


def test_render_has_both_tables_and_honest_reading():
    body = rr.render(*rr.load_inputs())
    assert body.count('| Level | Return |') == 2
    assert '### Honest reading' in body and '**Live record.**' in body
