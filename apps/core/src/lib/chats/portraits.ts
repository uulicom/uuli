const subjects = [
  'Wavy hair and round glasses',
  'Violet bob',
  'Owl with glasses',
  'Teal robot',
  'Green beanie',
  'Silver bun',
  'Otter in headphones',
  'Red curls',
  'Purple sari',
  'Hiker with goggles',
  'Penguin in a red scarf',
  'Cream headscarf',
  'Chef',
  'Yellow headband',
  'Panda',
  'Silver beard',
  'Pink headphones',
  'Scientist with glasses',
  'Rabbit with a flower',
  'Photographer',
  'Sunflower hat',
  'Violet robot',
  'Koala with goggles',
  'Artist in a beret',
  'White headband',
  'Braids and headphones',
  'Hedgehog with goggles',
  'Mustache and straw hat',
  'Aviator goggles',
  'Tiger in a hoodie',
  'Gold hoops',
  'Short black bob',
  'Blond curls',
  'Flower in a bun',
  'Frog in a raincoat',
  'Pink curls',
  'Purple turban',
  'Safari hat',
  'Robot cat',
  'Curly hair and glasses'
];
export const gallery = subjects.map((_, index) => 'portrait:guest-' + (index + 1));
export const portraitName = (index: number) => subjects[index];

// The five rows of the illustration have slightly different heights.
const cuts = [0, 206, 420, 626, 823, 992];
export function portraitCrop(icon: string) {
  const index = gallery.indexOf(icon);
  if (index < 0) return;
  const row = Math.floor(index / 8);
  const top = cuts[row] + 2;
  const height = cuts[row + 1] - top - 4;
  return {
    position:
      (((index % 8) * 198.25 + 2) * 100) / (1586 - 194.25) +
      '% ' +
      (top * 100) / (992 - height) +
      '%',
    size: (1586 * 100) / 194.25 + '% ' + (992 * 100) / height + '%'
  };
}
