import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from scrapers.filename_sanitizer import sanitize_filename, sanitize_download_url, build_standard_filename
from scrapers.direct_resolver import is_trap_or_dead, is_direct_media_url, is_strict_title_match, _unwrap_query_url


class ScraperUnitTests(unittest.TestCase):
    def test_sanitize_filename_strips_brands_preserves_words(self):
        self.assertEqual(
            sanitize_filename('The.Great.Indian.Kapil.Show.S05E05.1080p-HDHub4u.Ag.mkv'),
            'The.Great.Indian.Kapil.Show.S05E05.1080p.mkv'
        )
        self.assertEqual(
            sanitize_filename('How.To.Train.Your.Dragon.2025.1080p-SkymoviesHD.mkv'),
            'How.To.Train.Your.Dragon.2025.1080p.mkv'
        )
        self.assertEqual(
            sanitize_filename('Ethos.S02E01.1080p.WEB-DL-KatDrama.mkv'),
            'Ethos.S02E01.1080p.WEB-DL.mkv'
        )
        self.assertEqual(
            sanitize_filename('Pradhama Drishtiya Kuttakkar 2026 480p SD.mkv'),
            'Pradhama.Drishtiya.Kuttakkar.2026.480p.SD.mkv'
        )
        self.assertEqual(
            build_standard_filename('Mirzapur', quality='1080p', season=3, episode=2),
            'Mirzapur.S03E02.1080p.mkv'
        )

    def test_unwrap_base64_and_trap_detection(self):
        self.assertTrue(is_trap_or_dead('download.html?id=123'))
        self.assertTrue(is_trap_or_dead('https://greenmotors.club/?id=abc'))
        self.assertTrue(is_trap_or_dead('https://hubdrive.bar/file/123'))
        self.assertTrue(is_trap_or_dead('https://linkrit.com/linkspw/drive/embed.php?id=123'))
        self.assertTrue(is_trap_or_dead('https://z1.kmphotos.cv/file.mkv'))
        self.assertFalse(is_trap_or_dead('https://hubcloud.mov/drive/5xpf1qrnoepcpzu'))
        self.assertFalse(is_trap_or_dead('https://pub-49bc80d5bfe4414dade93b4212e38c77.r2.dev/4ad1362f'))

        b64 = 'https://inventoryidea.com/?r=aHR0cHM6Ly9odWJjZG4uY2x1Yi9kbC8/bGluaz1odHRwczovL3B1Yi00OWJjODBkNWJmZTQ0MTRkYWRlOTNiNDIxMmUzOGM3Ny5yMi5kZXYvNGFkMTM2MmYzZmQ2MjYzYWRlODJjMDZmZGM0OGIwMDk='
        self.assertEqual(
            _unwrap_query_url(b64),
            'https://pub-49bc80d5bfe4414dade93b4212e38c77.r2.dev/4ad1362f3fd6263ade82c06fdc48b009'
        )
        self.assertTrue(is_direct_media_url('https://pub-49bc80d5bfe4414dade93b4212e38c77.r2.dev/4ad1362f'))
        self.assertFalse(is_direct_media_url('https://hubdrive.blog/file/123'))

    def test_strict_title_match(self):
        self.assertFalse(is_strict_title_match('The Lover', 'The Last Letter From Your Lover (2021) 1080p', expected_year=1992, expect_series=False))
        self.assertFalse(is_strict_title_match('Bro', 'Brochevarevarura (2019) 1080p', expected_year=2023, expect_series=False))
        self.assertFalse(is_strict_title_match('Human', 'Human.Vapor.S01.1080p.WEB-DL.mkv', expected_year=2025, expect_series=True))
        self.assertTrue(is_strict_title_match('The Lover', 'The.Lover.1992.REMASTERED.1080p.mkv', expected_year=1992, expect_series=False))
        self.assertTrue(is_strict_title_match('Panchayat', 'Panchayat.S04.E01.1080p.WEB-DL.mkv', expect_series=True))
        self.assertFalse(is_strict_title_match('Mirzapur', 'Mirzapur.The.Movie.2026.1080p.mkv', expect_series=True))
        self.assertTrue(is_strict_title_match('Mirzapur', 'Mirzapur.The.Movie.2026.1080p.mkv', expect_series=False))


if __name__ == '__main__':
    unittest.main(verbosity=2)
