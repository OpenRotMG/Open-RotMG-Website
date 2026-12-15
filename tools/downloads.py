import hashlib

from native_client import with_native_endpoints


def build_downloads(root, source, easy, api, site):
    movie = with_native_endpoints(source, api, site)
    # The Easy Client already stores options under its own name; keep standalone storage apart from the browser's.
    easy = with_native_endpoints(easy, api, site, (b'OpenRotMGEasyClientOptions', b'OpenRotMGOnlineEasyOptions'))
    root.mkdir(parents=True, exist_ok=True)
    (root / 'openrotmg.swf').write_bytes(movie)
    (root / 'openrotmg-easy.swf').write_bytes(easy)
    return {'swf_sha256': hashlib.sha256(movie).hexdigest(), 'easy_swf_sha256': hashlib.sha256(easy).hexdigest()}
