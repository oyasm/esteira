import { failureOf, pipe } from "../src";

type CreateUserDTO = {
	name: string;
	email: string; 
};

type User = CreateUserDTO & {
	id: number;
};

const users: User[] = [];

const createUser = pipe<CreateUserDTO, User>("create-user")(
	{
		log: (s) => {
			console.log(JSON.stringify(s.input));
			return s.input;
		},
	},
	{
		parallel: {
			isUniqueEmail: (s) => {
				return !users.find((user) => user.email === s.input.email);
			},
      creaetUserEntity: (s) => {
				return { id: users.length === 0 ? 1 : (users[users.length - 1] as User).id + 1, ...s.input } as unknown as User;
			},
		},
	},
	{
		save: (s) => {
			if (!s.isUniqueEmail) throw new Error("Esse email já existe");

			users.push(s.creaetUserEntity);
			return s.creaetUserEntity;
		},
	},
);

	
try {
  const created = await createUser.run({
		email: "alanreisanjo@gmail.com",
		name: "Alan Reis",
	});
	const created2 = await createUser.run({
		email: "alanreisanjo@gmail.com",
		name: "Alan Reis",
	});
	// console.log("criado:", created);
} catch (e) {
	console.log(failureOf(e));
}

// console.log("lista:", users);
