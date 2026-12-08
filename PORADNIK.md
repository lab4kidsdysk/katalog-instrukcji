# Katalog instrukcji – poradnik krok po kroku

Ten poradnik prowadzi przez uruchomienie aplikacji od zera. Nie trzeba umieć programować: wszystko to klikanie i kopiowanie.

## Jak to działa (w skrócie)

1. **Dysk Google (konto firmowe)**: folder `instrukcje`, w nim folder dla każdego zestawu, a w nich PDF-y. To jedyne miejsce, w które wgrywasz instrukcje.
2. **Skrypt Google**: mały „pomocnik” na koncie firmowym. Czyta folder i przekazuje aplikacji listę oraz pliki. Prowadzi też arkusz z liczbą elementów.
3. **Aplikacja**: strona internetowa na darmowym hostingu GitHub Pages, którą instalujesz na tabletach i laptopach jako ikonkę. Pobiera PDF-y do pamięci urządzenia, więc działa bez internetu.

---

## Krok 1. Skrypt Google (ok. 10 minut, robisz raz)

Zaloguj się w przeglądarce na **firmowe** konto Google (to, na którym jest folder `instrukcje`).

1. Wejdź na **https://script.google.com** i kliknij **Nowy projekt**.
2. Kliknij nazwę „Projekt bez tytułu” u góry i zmień ją na `Katalog instrukcji`.
3. W edytorze zobaczysz plik `Kod.gs` z kilkoma linijkami. Zaznacz wszystko (Ctrl+A) i usuń.
4. Wklej całą zawartość pliku `apps-script/Code.gs` (dostaniesz go ode mnie) i zapisz (Ctrl+S).
5. Na pasku u góry wybierz z listy funkcję **setup** i kliknij **Uruchom**.
6. Google poprosi o zgodę. To normalne, bo skrypt musi czytać Twój Dysk:
   - kliknij **Sprawdź uprawnienia** i wybierz firmowe konto,
   - pojawi się ostrzeżenie „Google nie zweryfikował tej aplikacji”. To dlatego, że skrypt napisaliśmy sami, a nie duża firma. Kliknij **Zaawansowane**, potem **Przejdź do: Katalog instrukcji (niebezpieczne)**,
   - kliknij **Zezwól**.
7. Na dole otworzy się „Dziennik wykonania”. Znajdziesz tam:
   - link do nowego **arkusza z liczbą elementów**,
   - **TAJNY KLUCZ**: skopiuj go i zachowaj.
8. Kliknij niebieski przycisk **Wdróż** (prawy górny róg), potem **Nowe wdrożenie**.
   - Kliknij ikonkę zębatki obok „Wybierz typ” i wybierz **Aplikacja internetowa**.
   - Opis: `Katalog`.
   - Wykonaj jako: **Ja**.
   - Kto ma dostęp: **Każdy**.
   - Kliknij **Wdróż** i skopiuj **adres URL aplikacji internetowej** (kończy się na `/exec`).

> „Każdy” brzmi groźnie, ale bez tajnego klucza skrypt nic nie pokaże. Udostępnia też tylko pliki z folderu `instrukcje`.

Odeślij mi **adres /exec**. Klucza nie musisz mi wysyłać, wpiszesz go sam w aplikacji.

## Krok 2. GitHub, czyli darmowy hosting aplikacji (ok. 10 minut, robisz raz)

1. Załóż konto na **https://github.com/signup** (najlepiej na firmowy e-mail).
2. Utwórz repozytorium (to po prostu folder na pliki aplikacji): **https://github.com/new**
   - Repository name: `katalog-instrukcji`
   - Zaznacz **Public**. W repozytorium będzie tylko kod aplikacji, bez instrukcji i bez klucza.
   - Kliknij **Create repository**.
3. Połącz GitHuba z Claude: **https://claude.ai/connect-github** i zainstaluj aplikację Claude na tym repozytorium.
4. Napisz mi, że gotowe. Wgram pliki i włączę stronę. Aplikacja będzie pod adresem w rodzaju
   `https://TWOJA-NAZWA.github.io/katalog-instrukcji/`.

## Krok 3. Instalacja na tabletach i laptopach (2 minuty na urządzenie)

Najpierw na swoim komputerze otwórz aplikację, wejdź w **Ustawienia**, wpisz adres `/exec` i klucz, a potem kliknij **Zapisz i synchronizuj**. Niżej pojawi się **link konfiguracyjny**. Wyślij go sobie (np. mailem na konto firmowe).

Na każdym urządzeniu, przy włączonym Wi-Fi:

**Tablet z Androidem (Chrome):**
1. Otwórz link konfiguracyjny w Chrome. Aplikacja sama się połączy i zacznie pobierać instrukcje.
2. Menu ⋮ (prawy górny róg), potem **Dodaj do ekranu głównego** (albo **Zainstaluj aplikację**).
3. Poczekaj, aż pasek pobierania zniknie. Od teraz otwieraj aplikację ikonką.

**Laptop z Windows (Chrome lub Edge):**
1. Otwórz link konfiguracyjny.
2. Kliknij ikonkę instalacji po prawej stronie paska adresu (monitor ze strzałką) i potwierdź **Zainstaluj**.
3. Aplikacja pojawi się w menu Start.

> Link konfiguracyjny daje dostęp do instrukcji. Nie wysyłaj go poza firmę.

## Krok 4. Codzienna praca

- **Nowa instrukcja**: wrzuć PDF do folderu zestawu na Dysku. Nazwa pliku to nazwa widoczna w aplikacji.
- **Nowy zestaw**: utwórz nowy folder wewnątrz `instrukcje`.
- **Okładka zestawu**: wrzuć do folderu zestawu obrazek z logo (PNG lub JPG, najlepiej z „okładka” albo „logo” w nazwie). Bez obrazka okładką jest pierwsza instrukcja.
- **Poprawiona instrukcja**: najlepiej użyj w Dysku opcji *Zarządzaj wersjami → Prześlij nową wersję*. Możesz też usunąć stary plik i wgrać nowy pod tą samą nazwą.
- **Usunięcie**: usuń plik z Dysku, a zniknie z urządzeń przy najbliższej synchronizacji.
- **Liczba elementów**: otwórz arkusz „Katalog instrukcji – liczba elementów” i wpisz liczbę w kolumnie C. Nowe instrukcje dopisują się do arkusza same (przy synchronizacji). W kolumnie D („Strona okładki”) możesz wpisać numer strony, która ma być miniaturką instrukcji, albo słowo „ostatnia”. Kolumny „ID pliku” nie zmieniaj.

**Kiedy urządzenia się aktualizują?** Za każdym razem, gdy aplikacja jest otwarta i jest internet (nie częściej niż raz na godzinę), oraz zawsze po naciśnięciu żółtego przycisku **Synchronizuj**. Pobierane są tylko nowe i zmienione pliki. Najprościej: po przywiezieniu tabletów do firmy otwórz na każdym aplikację albo naciśnij „Synchronizuj”.

## Gdy coś nie działa

| Objaw | Co zrobić |
|---|---|
| „Zły klucz” | W Ustawieniach wpisz klucz jeszcze raz. W skrypcie funkcja `pokazKlucz` wyświetli go ponownie. |
| „Skrypt Google nie zwrócił danych” | Sprawdź w kroku 1.8, czy dostęp to **Każdy**. |
| Nowej instrukcji nie widać | Upewnij się, że jest internet, i naciśnij „Synchronizuj”. Plik musi być PDF-em w folderze zestawu. |
| Instrukcja jest szara („nie pobrana”) | Pobieranie się nie skończyło. Połącz z Wi-Fi i naciśnij „Synchronizuj”. |
| Zmieniłeś kod skryptu | **Wdróż → Zarządzaj wdrożeniami → ✏️ → Wersja: Nowa wersja → Wdróż**. Adres zostaje ten sam. |
