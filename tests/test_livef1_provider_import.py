def test_livef1_provider_status_shape():
    from f1_app import livef1_provider
    st = livef1_provider.status()
    assert isinstance(st, dict)
    assert st.get("ok") is True
    assert "enabled" in st
    assert "fresh" in st
