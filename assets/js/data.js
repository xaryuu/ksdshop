/* KSD Shop — sample catalog data.
 * Replace CARDS with real inventory (or load it from PHP/MySQL) when going live.
 * Each base card is expanded into listings (one per condition × printing), each with its own stock and price.
 */
window.KSD = (() => {
  const SETS = [
    { id: 'dri', name: 'Destined Rivals', code: 'DRI', date: '2025-05-30', total: 182, series: 'Scarlet & Violet' },
    { id: 'jtg', name: 'Journey Together', code: 'JTG', date: '2025-03-28', total: 159, series: 'Scarlet & Violet' },
    { id: 'pre', name: 'Prismatic Evolutions', code: 'PRE', date: '2025-01-17', total: 131, series: 'Scarlet & Violet' },
    { id: 'ssp', name: 'Surging Sparks', code: 'SSP', date: '2024-11-08', total: 191, series: 'Scarlet & Violet' },
    { id: 'scr', name: 'Stellar Crown', code: 'SCR', date: '2024-09-13', total: 142, series: 'Scarlet & Violet' },
    { id: 'sfa', name: 'Shrouded Fable', code: 'SFA', date: '2024-08-02', total: 64, series: 'Scarlet & Violet' },
    { id: 'twm', name: 'Twilight Masquerade', code: 'TWM', date: '2024-05-24', total: 167, series: 'Scarlet & Violet' },
    { id: 'tef', name: 'Temporal Forces', code: 'TEF', date: '2024-03-22', total: 162, series: 'Scarlet & Violet' },
    { id: 'paf', name: 'Paldean Fates', code: 'PAF', date: '2024-01-26', total: 91, series: 'Scarlet & Violet' },
    { id: 'par', name: 'Paradox Rift', code: 'PAR', date: '2023-11-03', total: 182, series: 'Scarlet & Violet' },
    { id: 'mew', name: '151', code: 'MEW', date: '2023-09-22', total: 165, series: 'Scarlet & Violet' },
    { id: 'obf', name: 'Obsidian Flames', code: 'OBF', date: '2023-08-11', total: 197, series: 'Scarlet & Violet' },
    { id: 'pal', name: 'Paldea Evolved', code: 'PAL', date: '2023-06-09', total: 193, series: 'Scarlet & Violet' },
    { id: 'svi', name: 'Scarlet & Violet', code: 'SVI', date: '2023-03-31', total: 198, series: 'Scarlet & Violet' },
    { id: 'sve', name: 'Scarlet & Violet Energies', code: 'SVE', date: '2023-03-31', total: 0, series: 'Scarlet & Violet' },
    { id: 'svp', name: 'SV Black Star Promos', code: 'SVP', date: '2023-01-01', total: 0, series: 'Promos' },
    { id: 'crz', name: 'Crown Zenith', code: 'CRZ', date: '2023-01-20', total: 159, series: 'Sword & Shield' },
    { id: 'evs', name: 'Evolving Skies', code: 'EVS', date: '2021-08-27', total: 203, series: 'Sword & Shield' },
    { id: 'bs', name: 'Base Set', code: 'BS', date: '1999-01-09', total: 102, series: 'Original Series' },
  ];

  const RARITY_ORDER = [
    'Common', 'Uncommon', 'Rare', 'Holo Rare', 'Double Rare', 'ACE SPEC Rare', 'Shiny Rare',
    'Ultra Rare', 'Illustration Rare', 'Special Illustration Rare', 'Hyper Rare',
    'Alternate Art Secret', 'Promo', 'Sealed Product',
  ];

  const RARITY_ABBR = {
    'Common': 'C', 'Uncommon': 'U', 'Rare': 'R', 'Holo Rare': 'HR', 'Double Rare': 'RR',
    'ACE SPEC Rare': 'ACE', 'Shiny Rare': 'SR', 'Ultra Rare': 'UR', 'Illustration Rare': 'IR',
    'Special Illustration Rare': 'SIR', 'Hyper Rare': 'HyR', 'Alternate Art Secret': 'AA',
    'Promo': 'PR', 'Sealed Product': 'Sealed',
  };

  const CARD_TYPES = [
    'Pokémon', 'Trainer – Supporter', 'Trainer – Item', 'Trainer – Pokémon Tool', 'Trainer – Stadium',
    'Basic Energy', 'Special Energy', 'Sealed Product',
  ];

  const CONDITIONS = [
    { id: 'NM', label: 'Near Mint (NM)', mult: 1 },
    { id: 'LP', label: 'Lightly Played (LP)', mult: 0.82 },
    { id: 'HP', label: 'Heavily Played (HP)', mult: 0.55 },
  ];

  const PRINTINGS = ['Normal', 'Holofoil', 'Reverse Holofoil', 'Cosmos Holofoil', 'Poké Ball', '1st Edition', 'Unlimited'];
  const PRINT_MULT = { 'Normal': 1, 'Holofoil': 1, 'Reverse Holofoil': 1.5, 'Cosmos Holofoil': 1.15, 'Poké Ball': 2.8, '1st Edition': 3.2, 'Unlimited': 1 };

  // [name, set, number, rarity, cardType, energyType, base NM price ₱, printings?]
  const P = 'Pokémon', SUP = 'Trainer – Supporter', ITM = 'Trainer – Item', TL = 'Trainer – Pokémon Tool',
        STD = 'Trainer – Stadium', BE = 'Basic Energy', SE = 'Special Energy', SEAL = 'Sealed Product';
  const CARDS = [
    // Pikachu
    ['Pikachu ex', 'ssp', '057', 'Double Rare', P, 'Lightning', 420],
    ['Pikachu ex', 'ssp', '238', 'Special Illustration Rare', P, 'Lightning', 27500],
    ['Pikachu ex', 'ssp', '247', 'Hyper Rare', P, 'Lightning', 9200],
    ['Pikachu', 'mew', '025', 'Common', P, 'Lightning', 30],
    ['Pikachu', 'paf', '131', 'Shiny Rare', P, 'Lightning', 380],
    ['Pikachu', 'svp', '088', 'Promo', P, 'Lightning', 240, ['Cosmos Holofoil']],
    ['Pikachu', 'bs', '058', 'Common', P, 'Lightning', 650, ['1st Edition', 'Unlimited']],
    ['Pikachu with Grey Felt Hat', 'svp', '085', 'Promo', P, 'Lightning', 4800, ['Holofoil']],
    // Snorlax
    ['Snorlax', 'mew', '143', 'Uncommon', P, 'Colorless', 45],
    ['Snorlax', 'svp', '051', 'Promo', P, 'Colorless', 160, ['Cosmos Holofoil']],
    ['Snorlax', 'sfa', '049', 'Rare', P, 'Colorless', 70],
    ['Snorlax', 'mew', '051', 'Illustration Rare', P, 'Colorless', 2150],
    // Slowpoke
    ['Slowpoke', 'mew', '079', 'Common', P, 'Water', 25],
    ['Slowpoke', 'scr', '016', 'Common', P, 'Water', 20],
    ['Slowpoke', 'svp', '139', 'Promo', P, 'Water', 140, ['Cosmos Holofoil']],
    ['Slowbro', 'mew', '080', 'Uncommon', P, 'Water', 35],
    // Psyduck
    ['Psyduck', 'mew', '054', 'Common', P, 'Water', 25],
    ['Psyduck', 'mew', '175', 'Illustration Rare', P, 'Water', 1150],
    ['Psyduck', 'ssp', '038', 'Common', P, 'Water', 20],
    ['Psyduck', 'svp', '204', 'Promo', P, 'Water', 180, ['Cosmos Holofoil']],
    // Piplup
    ['Piplup', 'tef', '036', 'Common', P, 'Water', 25],
    ['Piplup', 'pre', '017', 'Common', P, 'Water', 35],
    ['Piplup', 'twm', '191', 'Illustration Rare', P, 'Water', 850],
    ['Piplup', 'paf', '122', 'Shiny Rare', P, 'Water', 260],
    // Eevee family
    ['Eevee', 'mew', '133', 'Common', P, 'Colorless', 35],
    ['Eevee', 'pre', '074', 'Common', P, 'Colorless', 60],
    ['Eevee ex', 'pre', '075', 'Double Rare', P, 'Colorless', 650],
    ['Eevee ex', 'pre', '167', 'Special Illustration Rare', P, 'Colorless', 12500],
    ['Eevee', 'svp', '173', 'Promo', P, 'Colorless', 190, ['Cosmos Holofoil']],
    ['Umbreon ex', 'pre', '161', 'Special Illustration Rare', P, 'Darkness', 72000],
    ['Umbreon ex', 'pre', '060', 'Double Rare', P, 'Darkness', 1350],
    ['Umbreon VMAX', 'evs', '215', 'Alternate Art Secret', P, 'Darkness', 98000],
    ['Sylveon ex', 'pre', '156', 'Special Illustration Rare', P, 'Psychic', 14500],
    ['Espeon ex', 'pre', '155', 'Special Illustration Rare', P, 'Psychic', 11800],
    ['Leafeon ex', 'pre', '144', 'Special Illustration Rare', P, 'Grass', 8200],
    ['Glaceon ex', 'pre', '150', 'Special Illustration Rare', P, 'Water', 7600],
    // Fan favorites & meta
    ['Charizard ex', 'obf', '125', 'Double Rare', P, 'Darkness', 520],
    ['Charizard ex', 'obf', '223', 'Special Illustration Rare', P, 'Darkness', 6800],
    ['Charizard ex', 'mew', '199', 'Special Illustration Rare', P, 'Fire', 11500],
    ['Charizard ex', 'paf', '234', 'Special Illustration Rare', P, 'Darkness', 9900],
    ['Charizard', 'bs', '004', 'Holo Rare', P, 'Fire', 38000, ['1st Edition', 'Unlimited']],
    ['Charmander', 'mew', '168', 'Illustration Rare', P, 'Fire', 1650],
    ['Squirtle', 'mew', '170', 'Illustration Rare', P, 'Water', 1250],
    ['Bulbasaur', 'mew', '166', 'Illustration Rare', P, 'Grass', 1450],
    ['Mew ex', 'mew', '151', 'Double Rare', P, 'Psychic', 380],
    ['Mew ex', 'mew', '205', 'Hyper Rare', P, 'Psychic', 2400],
    ['Gardevoir ex', 'svi', '086', 'Double Rare', P, 'Psychic', 180],
    ['Miraidon ex', 'svi', '081', 'Double Rare', P, 'Lightning', 160],
    ['Iron Hands ex', 'par', '070', 'Double Rare', P, 'Lightning', 140],
    ['Roaring Moon ex', 'par', '124', 'Double Rare', P, 'Darkness', 130],
    ['Gholdengo ex', 'par', '139', 'Double Rare', P, 'Metal', 220],
    ['Raging Bolt ex', 'tef', '123', 'Double Rare', P, 'Dragon', 260],
    ['Dragapult ex', 'twm', '130', 'Double Rare', P, 'Dragon', 340],
    ['Greninja ex', 'twm', '214', 'Special Illustration Rare', P, 'Darkness', 9800],
    ['Bloodmoon Ursaluna ex', 'twm', '141', 'Double Rare', P, 'Colorless', 190],
    ['Pidgeot ex', 'obf', '164', 'Double Rare', P, 'Colorless', 290],
    ['Terapagos ex', 'scr', '128', 'Double Rare', P, 'Colorless', 240],
    ['Lillie\'s Clefairy ex', 'jtg', '056', 'Double Rare', P, 'Psychic', 310],
    ['Team Rocket\'s Mewtwo ex', 'dri', '081', 'Double Rare', P, 'Psychic', 480],
    ['Team Rocket\'s Mewtwo ex', 'dri', '231', 'Special Illustration Rare', P, 'Psychic', 16500],
    ['Giratina VSTAR', 'crz', 'GG69', 'Alternate Art Secret', P, 'Dragon', 13500, ['Holofoil']],
    ['Rayquaza VMAX', 'evs', '218', 'Alternate Art Secret', P, 'Dragon', 42000],
    // Trainers
    ['Professor\'s Research', 'svi', '189', 'Uncommon', SUP, 'Trainer', 25],
    ['Boss\'s Orders', 'pal', '172', 'Rare', SUP, 'Trainer', 45],
    ['Iono', 'pal', '185', 'Uncommon', SUP, 'Trainer', 40],
    ['Iono', 'pal', '269', 'Special Illustration Rare', SUP, 'Trainer', 3900],
    ['Arven', 'svi', '166', 'Uncommon', SUP, 'Trainer', 30],
    ['Crispin', 'scr', '133', 'Uncommon', SUP, 'Trainer', 35],
    ['Lana\'s Aid', 'twm', '155', 'Uncommon', SUP, 'Trainer', 25],
    ['Nest Ball', 'svi', '181', 'Uncommon', ITM, 'Trainer', 20],
    ['Ultra Ball', 'svi', '196', 'Uncommon', ITM, 'Trainer', 25],
    ['Rare Candy', 'svi', '191', 'Uncommon', ITM, 'Trainer', 25],
    ['Super Rod', 'pal', '188', 'Uncommon', ITM, 'Trainer', 20],
    ['Buddy-Buddy Poffin', 'tef', '144', 'Uncommon', ITM, 'Trainer', 30],
    ['Earthen Vessel', 'par', '163', 'Uncommon', ITM, 'Trainer', 30],
    ['Night Stretcher', 'sfa', '061', 'Uncommon', ITM, 'Trainer', 35],
    ['Counter Catcher', 'par', '160', 'Uncommon', ITM, 'Trainer', 25],
    ['Switch', 'svi', '194', 'Common', ITM, 'Trainer', 15],
    ['Defiance Band', 'svi', '169', 'Uncommon', TL, 'Trainer', 20],
    ['Artazon', 'pal', '171', 'Uncommon', STD, 'Trainer', 20],
    ['Area Zero Underdepths', 'scr', '131', 'Uncommon', STD, 'Trainer', 35],
    // ACE SPECs
    ['Prime Catcher', 'tef', '157', 'ACE SPEC Rare', ITM, 'Trainer', 160],
    ['Master Ball', 'tef', '153', 'ACE SPEC Rare', ITM, 'Trainer', 120],
    ['Unfair Stamp', 'twm', '165', 'ACE SPEC Rare', ITM, 'Trainer', 140],
    ['Secret Box', 'twm', '163', 'ACE SPEC Rare', ITM, 'Trainer', 110],
    ['Maximum Belt', 'tef', '154', 'ACE SPEC Rare', TL, 'Trainer', 90],
    ['Hero\'s Cape', 'tef', '152', 'ACE SPEC Rare', TL, 'Trainer', 85],
    ['Precious Trolley', 'ssp', '185', 'ACE SPEC Rare', ITM, 'Trainer', 95],
    ['Neo Upper Energy', 'tef', '162', 'ACE SPEC Rare', SE, 'Colorless', 80],
    ['Legacy Energy', 'twm', '167', 'ACE SPEC Rare', SE, 'Colorless', 150],
    // Energy
    ['Basic Fire Energy', 'sve', '002', 'Common', BE, 'Fire', 15, ['Normal']],
    ['Basic Water Energy', 'sve', '003', 'Common', BE, 'Water', 15, ['Normal']],
    ['Basic Lightning Energy', 'sve', '004', 'Common', BE, 'Lightning', 15, ['Normal']],
    ['Basic Psychic Energy', 'sve', '005', 'Common', BE, 'Psychic', 15, ['Normal']],
    ['Basic Grass Energy', 'sve', '001', 'Common', BE, 'Grass', 15, ['Normal']],
    ['Basic Fighting Energy', 'sve', '006', 'Common', BE, 'Fighting', 15, ['Normal']],
    ['Basic Darkness Energy', 'sve', '007', 'Common', BE, 'Darkness', 15, ['Normal']],
    ['Basic Metal Energy', 'sve', '008', 'Common', BE, 'Metal', 15, ['Normal']],
    ['Jet Energy', 'pal', '190', 'Uncommon', SE, 'Colorless', 30],
    ['Reversal Energy', 'pal', '192', 'Uncommon', SE, 'Colorless', 30],
    ['Mist Energy', 'tef', '161', 'Uncommon', SE, 'Colorless', 25],
    ['Gift Energy', 'twm', '171', 'Uncommon', SE, 'Colorless', 30],
    ['Luminous Energy', 'pal', '191', 'Uncommon', SE, 'Colorless', 25],
    // Sealed
    ['Prismatic Evolutions Elite Trainer Box', 'pre', 'ETB', 'Sealed Product', SEAL, 'Sealed', 8900, [null]],
    ['Prismatic Evolutions Booster Bundle', 'pre', 'BUNDLE', 'Sealed Product', SEAL, 'Sealed', 3600, [null]],
    ['Surging Sparks Booster Box', 'ssp', 'BOX', 'Sealed Product', SEAL, 'Sealed', 9800, [null]],
    ['Surging Sparks Booster Pack', 'ssp', 'PACK', 'Sealed Product', SEAL, 'Sealed', 280, [null]],
    ['151 Booster Bundle', 'mew', 'BUNDLE', 'Sealed Product', SEAL, 'Sealed', 2700, [null]],
    ['Destined Rivals Elite Trainer Box', 'dri', 'ETB', 'Sealed Product', SEAL, 'Sealed', 4300, [null]],
    ['Journey Together Booster Pack', 'jtg', 'PACK', 'Sealed Product', SEAL, 'Sealed', 260, [null]],
    ['Paldean Fates Tech Sticker Collection', 'paf', 'COLL', 'Sealed Product', SEAL, 'Sealed', 1450, [null]],
  ];

  const setById = Object.fromEntries(SETS.map(s => [s.id, s]));

  function hash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  const slug = s => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

  function printingsFor(set, rarity) {
    if (set === 'pre' && ['Common', 'Uncommon', 'Rare'].includes(rarity)) return ['Normal', 'Reverse Holofoil', 'Poké Ball'];
    if (['Common', 'Uncommon'].includes(rarity)) return ['Normal', 'Reverse Holofoil'];
    if (rarity === 'Rare') return ['Holofoil', 'Reverse Holofoil'];
    if (rarity === 'ACE SPEC Rare') return ['Normal', 'Reverse Holofoil'];
    if (rarity === 'Promo') return ['Cosmos Holofoil'];
    return ['Holofoil'];
  }

  function roundPrice(n) {
    if (n >= 5000) return Math.round(n / 50) * 50;
    if (n >= 500) return Math.round(n / 10) * 10;
    return Math.max(15, Math.round(n / 5) * 5);
  }

  const cardsById = {};
  const LISTINGS = [];
  for (const [name, set, number, rarity, cardType, energy, base, printOverride] of CARDS) {
    const s = setById[set];
    const id = slug(`${name}-${s.code}-${number}`);
    const sealed = cardType === SEAL;
    const card = { id, name, set, setName: s.name, setCode: s.code, number, total: s.total, rarity, cardType, energy, base, date: s.date, sealed };
    cardsById[id] = card;
    const printings = printOverride || printingsFor(set, rarity);
    const conds = sealed ? [null] : base >= 5000 ? ['NM', 'LP'] : ['NM', 'LP', 'HP'];
    for (const printing of printings) {
      for (const cond of conds) {
        const h = hash(`${id}|${printing}|${cond}`);
        if (cond === 'HP' && h % 3 === 0) continue;
        if (cond === 'LP' && printing === 'Poké Ball' && h % 2 === 0) continue;
        let stock;
        if (base >= 5000) stock = h % 5 === 0 ? 0 : 1 + (h % 3);
        else stock = h % 7 === 0 ? 0 : 1 + ((h >>> 3) % (cond === 'NM' ? 16 : 8));
        const condMult = cond ? CONDITIONS.find(c => c.id === cond).mult : 1;
        const price = roundPrice(base * condMult * (printing ? PRINT_MULT[printing] : 1));
        LISTINGS.push({
          ...card,
          sku: `${id}--${slug(printing || 'sealed')}--${(cond || 'new').toLowerCase()}`,
          cardId: id, condition: cond, printing, stock, price,
        });
      }
    }
  }

  return { SETS, setById, RARITY_ORDER, RARITY_ABBR, CARD_TYPES, CONDITIONS, PRINTINGS, LISTINGS, cardsById };
})();
