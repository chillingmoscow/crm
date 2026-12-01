import assert from "node:assert/strict";
import { test } from "node:test";

import { birthdayLine, genitiveFirstName } from "./birthday-line.ts";

test("родительный падеж имени: «у Никиты», «у Анны», «у Игоря»", () => {
  assert.equal(genitiveFirstName("Никита", "male"), "Никиты");
  assert.equal(genitiveFirstName("Анна", "female"), "Анны");
  assert.equal(genitiveFirstName("Ольга", "female"), "Ольги");
  assert.equal(genitiveFirstName("Мария", "female"), "Марии");
  assert.equal(genitiveFirstName("Илья", "male"), "Ильи");
  assert.equal(genitiveFirstName("Иван", "male"), "Ивана");
  assert.equal(genitiveFirstName("Андрей", "male"), "Андрея");
  assert.equal(genitiveFirstName("Игорь", "male"), "Игоря");
  assert.equal(genitiveFirstName("Любовь", "female"), "Любови");
  assert.equal(genitiveFirstName(" Никита ", null), "Никиты");
});

test("имя, которое не склоняем уверенно, — null", () => {
  assert.equal(genitiveFirstName("Кейт", "female"), null);
  assert.equal(genitiveFirstName("Игорь", null), null);
  assert.equal(genitiveFirstName("Иван", "female"), null);
  assert.equal(genitiveFirstName("Nikita", "male"), null);
  assert.equal(genitiveFirstName("", "male"), null);
  assert.equal(genitiveFirstName("Анна-Мария", "female"), null);
});

test("строка главной", () => {
  assert.equal(birthdayLine([]), null);
  assert.equal(birthdayLine([{ name: "Никита", gender: "male" }]), "Сегодня на смене день рождения у Никиты");
  assert.equal(
    birthdayLine([
      { name: "Никита", gender: "male" },
      { name: "Анна", gender: "female" },
    ]),
    "Сегодня на смене день рождения у Никиты и Анны",
  );
  assert.equal(
    birthdayLine([
      { name: "Никита", gender: "male" },
      { name: "Анна", gender: "female" },
      { name: "Игорь", gender: "male" },
    ]),
    "Сегодня на смене день рождения у Никиты, Анны и Игоря",
  );
  assert.equal(
    birthdayLine([
      { name: "Кейт", gender: "female" },
      { name: "Никита", gender: "male" },
    ]),
    "Сегодня на смене день рождения: Кейт, Никита",
  );
  assert.equal(birthdayLine([{ name: "  ", gender: null }]), null);
});
