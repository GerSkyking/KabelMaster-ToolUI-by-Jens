"""Zustandslose Such-Engine, gemeinsam genutzt von Reiter 1 (Einzelne Suche)
und Reiter 2 (Stapelsuche) - es gibt keine zweite Such-Implementierung.
"""
from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass

import pandas as pd

from core.models.search_options import SearchOptions


@dataclass
class SearchResult:
    matched_indices: list[int]
    total_matches: int


def stringify_cell(value: object) -> str:
    """Wandelt einen Zellwert in einen Anzeige-String um, NaN/None werden zu leerem String.

    Öffentlich, da auch der Export-Payload-Builder (core/export) dieselbe
    Stringifizierung benötigt, um z. B. Trennzeilen-Spaltenwerte zu vergleichen.
    """
    if value is None or (isinstance(value, float) and pd.isna(value)):
        return ""
    return str(value)


def cell_matches(
    cell: str,
    term: str,
    case_insensitive: bool = True,
    exact: bool = False,
    exclude_terms: Sequence[str] = (),
) -> bool:
    """Prüft eine Zelle gegen einen Suchbegriff.

    * ``exact``: die gesamte Zelle (ohne Randleerzeichen) muss dem Begriff entsprechen.
    * ``exclude_terms``: längere Begriffe, die den Suchbegriff enthalten (z. B. "ResMS"
      bei "Res"). Ihre Vorkommen werden vor dem Vergleich aus der Zelle entfernt, damit
      "ResMS" nicht als Treffer für "Res" zählt, "Res ... ResMS" aber weiterhin.
    """
    needle = term.lower() if case_insensitive else term
    haystack = cell.lower() if case_insensitive else cell
    if exact:
        return haystack.strip() == needle.strip()
    for other in exclude_terms:
        other_cmp = other.lower() if case_insensitive else other
        if other_cmp and other_cmp != needle:
            haystack = haystack.replace(other_cmp, "\x00")
    return needle in haystack


def longer_terms_containing(term: str, all_terms: Iterable[str], case_insensitive: bool = True) -> list[str]:
    """Andere aktive Begriffe, die ``term`` echt als Teilstring enthalten."""
    needle = term.strip().lower() if case_insensitive else term.strip()
    result: list[str] = []
    for other in all_terms:
        cmp = other.strip().lower() if case_insensitive else other.strip()
        if cmp and cmp != needle and needle in cmp:
            result.append(other.strip())
    return result


class SearchEngine:
    """Führt Enthält-Suchen (optional exakt) über eine oder mehrere Spalten aus."""

    def search(self, dataframe: pd.DataFrame, options: SearchOptions) -> SearchResult:
        if not options.search_columns or len(options.term) < options.min_chars:
            return SearchResult(matched_indices=[], total_matches=0)

        mask = self._build_mask(
            dataframe, options.search_columns, options.term, options.case_insensitive,
            options.exact, options.exclude_terms,
        )
        matched = dataframe.index[mask].tolist()
        return SearchResult(matched_indices=matched, total_matches=len(matched))

    def find_matches_with_actual_values(
        self,
        dataframe: pd.DataFrame,
        columns: list[str],
        term: str,
        case_insensitive: bool = True,
        exact: bool = False,
        exclude_terms: Sequence[str] = (),
    ) -> tuple[pd.DataFrame, dict[int, list[str]]]:
        """Liefert Treffer-Zeilen sowie je Zeile die tatsächlich getroffenen Zellwerte.

        Wird für die Ergebnis-Spalte der Stapelsuche benötigt: bei Suchbegriff
        "X1" und Zellinhalt "X123" muss das Ergebnis "X123" enthalten, nicht "X1".
        """
        mask = self._build_mask(dataframe, columns, term, case_insensitive, exact, exclude_terms)
        matched_df = dataframe.loc[mask]

        match_values: dict[int, list[str]] = {}
        for idx, row in matched_df.iterrows():
            values: list[str] = []
            for column in columns:
                cell_str = stringify_cell(row[column])
                if cell_matches(cell_str, term, case_insensitive, exact, exclude_terms):
                    values.append(cell_str)
            match_values[idx] = values

        return matched_df, match_values

    def find_matched_columns(
        self,
        dataframe: pd.DataFrame,
        search_columns: list[str],
        term: str,
        case_insensitive: bool = True,
        exact: bool = False,
        exclude_terms: Sequence[str] = (),
    ) -> dict[int, list[str]]:
        """Gibt je Trefferzeile die Liste der Spalten zurück, in denen der Begriff gefunden wurde.

        Wird von HighlightPayloadBuilder benötigt, um zellengenau färben zu können.
        """
        mask = self._build_mask(dataframe, search_columns, term, case_insensitive, exact, exclude_terms)
        matched_df = dataframe.loc[mask]
        result: dict[int, list[str]] = {}
        for idx, row in matched_df.iterrows():
            result[int(idx)] = [
                col for col in search_columns
                if cell_matches(stringify_cell(row[col]), term, case_insensitive, exact, exclude_terms)
            ]
        return result

    @staticmethod
    def _build_mask(
        dataframe: pd.DataFrame,
        columns: list[str],
        term: str,
        case_insensitive: bool,
        exact: bool = False,
        exclude_terms: Sequence[str] = (),
    ) -> pd.Series:
        mask = pd.Series(False, index=dataframe.index)
        for column in columns:
            hits = dataframe[column].map(
                lambda value: cell_matches(stringify_cell(value), term, case_insensitive, exact, exclude_terms)
            )
            mask = mask | hits.astype(bool)
        return mask