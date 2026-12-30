import { compassHeading, smoothAngle } from './compass';

describe('compassHeading', () => {
  it('aufrechtes Gerät, Rückseite nach Norden/Osten/Süden/Westen', () => {
    // alpha = Drehung um die Hochachse (gegen den Uhrzeigersinn von Nord aus), beta 90 = aufrecht
    expect(compassHeading(0, 90, 0)).toBeCloseTo(0, 3);
    expect(compassHeading(270, 90, 0)).toBeCloseTo(90, 3);
    expect(compassHeading(180, 90, 0)).toBeCloseTo(180, 3);
    expect(compassHeading(90, 90, 0)).toBeCloseTo(270, 3);
  });

  it('flaches Gerät: Richtung der Oberkante', () => {
    expect(compassHeading(0, 0, 0)).toBeCloseTo(0, 3);
    expect(compassHeading(90, 0, 0)).toBeCloseTo(270, 3);
    expect(compassHeading(270, 0, 0)).toBeCloseTo(90, 3);
  });
});

describe('smoothAngle', () => {
  it('springt nicht über 0/360', () => {
    const v = smoothAngle(350, 10, 0.5);
    expect(v).toBeCloseTo(0, 3);
  });
  it('übernimmt den ersten Wert', () => {
    expect(smoothAngle(null, 123)).toBe(123);
  });
});
