import pytest

from scripts.compare_sdrf_batch import compare, read_table, evaluate


def test_reordered_renamed_pools_and_repeated_headers(tmp_path):
    header = 'source name\tcomment[data file]\tcomment[label]\tcomment[test]\tcomment[test]\n'
    path = tmp_path / 'file.tsv'
    path.write_text(header + 'pool\tone x.raw\tTMT126\tA\tB\npool\ttwo.raw\tTMT126\tC\tD\n')
    ref = read_table(path)
    path.write_text(header + 'A\ttwo.raw\tTMT126\tC\tD\nA\thttps://x/one%20x.raw?q=1\tNT=TMT126;AC=1\tA\tX\n')
    data = read_table(path)
    result = compare(data, ref)
    assert result['same_source_pairs']['f1'] == 1
    assert result['fields']['agreement'] == .75
    assert result['differences'][0]['column'] == 'comment[test] #2'
    data[('two.raw','tmt126')]['source name'] = 'B'
    assert compare(data, ref)['same_source_pairs']['f1'] == 0
    del data[('two.raw','tmt126')]
    result = compare(data, ref)
    assert result['fields']['coverage'] == .5
    assert result['same_source_pairs']['f1'] is None


def test_ambiguous_inputs_and_unsuccessful_exports(tmp_path):
    path = tmp_path / 'table.tsv'
    path.write_text('source name\tcomment[data file]\nA\tx.raw\nB\tx.raw\n')
    with pytest.raises(ValueError, match='ambiguous'):
        read_table(path)
    (tmp_path / 'summary.csv').write_text('accession,status\nPXD1,blocked\nPXD2,success\n')
    result = evaluate(tmp_path, tmp_path)
    assert result['compared'] == 0 and result['completion'] == .5
